"""Authenticated editor routes in the lab preview."""
from contextlib import closing
from http.cookies import SimpleCookie, CookieError
from datetime import datetime, timezone
import hashlib
import hmac
import json
from pathlib import Path
import re
import secrets
import sqlite3
import time
import uuid
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
PRIVATE = ROOT.parent / '.local-admin'
STATIC = ROOT.parent / 'newsroom-public' / 'admin-editor'
MAX_IMAGE = 10 * 1024 * 1024
AGE = 8 * 3600
COOKIE = 'cosmos_admin'
ASSET = re.compile(r'(?:seed-[1-4]\.png|[a-f0-9-]{36}\.(?:png|jpg|webp))')
STATIC_FILES = {'editor.css': 'text/css', 'editor.js': 'application/javascript', 'motion.js': 'application/javascript',
                'html2canvas.min.js': 'application/javascript', 'seed.json': 'application/json'}
IMAGE_TYPES = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}


def signature(value):
    return hmac.new((PRIVATE / 'signing-key').read_bytes(), value.encode(), hashlib.sha256).hexdigest()


def logged_in(handler):
    cookies = SimpleCookie()
    try:
        cookies.load(handler.headers.get('Cookie', ''))
        token = cookies.get(COOKIE)
        if not token:
            return False
        expiry, nonce, expected = token.value.split('.')
        return int(expiry) > time.time() and hmac.compare_digest(signature(f'{expiry}.{nonce}'), expected)
    except (ValueError, CookieError):
        return False


def reply(handler, status, content=b'', mime='text/plain; charset=utf-8', headers=None):
    if isinstance(content, str):
        content = content.encode()
    handler.send_response(status)
    handler.send_header('Content-Type', mime)
    handler.send_header('Content-Length', str(len(content)))
    handler.send_header('Cache-Control', 'no-store')
    handler.send_header('X-Content-Type-Options', 'nosniff')
    handler.send_header('X-Frame-Options', 'DENY')
    for key, value in (headers or {}).items():
        handler.send_header(key, value)
    handler.end_headers()
    if handler.command != 'HEAD':
        handler.wfile.write(content)


def response_json(handler, value, status=200):
    reply(handler, status, json.dumps(value, ensure_ascii=False), 'application/json; charset=utf-8')


def redirect(handler, url, token=None):
    headers = {'Location': url}
    if token is not None:
        proto = handler.headers.get('X-Forwarded-Proto', '')
        secure = '; Secure' if proto == 'https' else ''
        headers['Set-Cookie'] = f'{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={AGE if token else 0}{secure}'
    reply(handler, 303, headers=headers)


def read_body(handler, limit):
    size = int(handler.headers.get('Content-Length', 0))
    if not 0 < size <= limit:
        raise ValueError('파일 또는 요청 크기를 확인해 주세요.')
    return handler.rfile.read(size)


def db():
    connection = sqlite3.connect(PRIVATE / 'cards.sqlite3')
    connection.execute('CREATE TABLE IF NOT EXISTS deck (id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
    return connection


def file_valid(body, mime):
    return ((mime == 'image/png' and body.startswith(b'\x89PNG\r\n\x1a\n'))
            or (mime == 'image/jpeg' and body.startswith(b'\xff\xd8\xff'))
            or (mime == 'image/webp' and body.startswith(b'RIFF') and body[8:12] == b'WEBP'))


def color(v):
    return isinstance(v, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', v)


def int_between(v, low, high):
    return type(v) is int and low <= v <= high


def valid_document(value):
    if not isinstance(value, dict):
        return False
    title, url, cards = (value.get(k) for k in ('title', 'url', 'cards'))
    if not isinstance(title, str) or len(title) > 250 or not isinstance(url, str) or len(url) > 1000:
        return False
    if url and (urlsplit(url).scheme not in ('http', 'https') or not urlsplit(url).hostname):
        return False
    if not isinstance(cards, list) or len(cards) != 4:
        return False
    for card in cards:
        if not isinstance(card, dict) or not color(card.get('background')):
            return False
        items = card.get('items')
        if not isinstance(items, list) or len(items) > 80:
            return False
        for row in items:
            if not isinstance(row, dict) or not isinstance(row.get('id'), str):
                return False
            if not int_between(row.get('w'), 40, 1080) or not int_between(row.get('x'), 0, 1080-row['w']):
                return False
            if not int_between(row.get('y'), 0, 1349):
                return False
            if row.get('kind') == 'image':
                if not int_between(row.get('h'), 40, 1350-row['y']) or not isinstance(row.get('asset'), str) or not ASSET.fullmatch(row['asset']):
                    return False
            elif row.get('kind') == 'text':
                if (not isinstance(row.get('text'), str) or len(row['text']) > 2400 or not color(row.get('color'))
                        or not int_between(row.get('size'), 8, 220) or row.get('font') not in ('sans', 'serif', 'mono')
                        or row.get('align') not in ('left', 'center', 'right') or row.get('weight') not in (400,600,800)):
                    return False
            else:
                return False
    return True


def serve(handler):
    path = urlsplit(handler.path).path
    if path not in ('/admin', '/admin-editor') and not path.startswith(('/admin/', '/admin-editor/')):
        return False
    method = handler.command
    try:
        route(handler, method, path)
    except (ValueError, UnicodeError):
        response_json(handler, {'error': '요청 형식이나 파일 크기를 확인해 주세요.'}, 400)
    return True


def route(handler, method, path):
    if method not in ('GET', 'HEAD') and handler.headers.get('Sec-Fetch-Site') in ('cross-site', 'same-site'):
        return response_json(handler, {'error': '이 페이지에서 요청해 주세요.'}, 403)
    if path == '/admin/login':
        if method in ('GET', 'HEAD'):
            return reply(handler, 200, (STATIC / 'login.html').read_bytes(), 'text/html; charset=utf-8')
        if method == 'POST':
            value = parse_qs(read_body(handler, 3000).decode()).get('password', [''])[0]
            if not hmac.compare_digest(value.encode(), (PRIVATE / 'password').read_bytes()):
                return reply(handler, 401, '비밀번호를 확인해 주세요.')
            token = f'{int(time.time())+AGE}.{secrets.token_hex(18)}'
            return redirect(handler, '/admin', f'{token}.{signature(token)}')
    if not logged_in(handler):
        if path.startswith('/admin/api/') or method not in ('GET', 'HEAD'):
            return response_json(handler, {'error': '관리자 로그인이 필요합니다.'}, 401)
        return redirect(handler, '/admin/login')
    if path == '/admin/logout' and method == 'POST':
        return redirect(handler, '/', '')
    if path in ('/admin', '/admin/') and method == 'GET':
        return reply(handler, 200, (STATIC / 'index.html').read_bytes(), 'text/html; charset=utf-8')
    if path.startswith('/admin-editor/') and method == 'GET':
        name = path.removeprefix('/admin-editor/')
        if name in STATIC_FILES:
            return reply(handler, 200, (STATIC / name).read_bytes(), STATIC_FILES[name])
    if path == '/admin/api/deck':
        with closing(db()) as connection, connection:
            if method == 'GET':
                row = connection.execute('SELECT data FROM deck WHERE id=1').fetchone()
                return response_json(handler, {'deck':json.loads(row[0]) if row else None})
            if method == 'PUT':
                data = json.loads(read_body(handler, 800_000))
                if not valid_document(data):
                    raise ValueError()
                connection.execute('INSERT INTO deck (id,data) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
                                   (json.dumps(data, ensure_ascii=False),))
                connection.commit()
                return response_json(handler, {'ok':True})
            if method == 'DELETE':
                connection.execute('DELETE FROM deck WHERE id=1')
                connection.commit()
                return response_json(handler, {'ok':True})
    if method == 'POST' and path in ('/admin/api/assets', '/admin/api/exports'):
        is_export = path.endswith('/exports')
        mime = handler.headers.get_content_type()
        data = read_body(handler, MAX_IMAGE)
        if not file_valid(data, mime) or (is_export and mime != 'image/png'):
            return response_json(handler, {'error':'지원되는 이미지 파일을 올려 주세요.'}, 415)
        name = str(uuid.uuid4()) + '.' + IMAGE_TYPES[mime]
        directory = PRIVATE / ('exports' if is_export else 'images')
        directory.mkdir(exist_ok=True)
        (directory / name).write_bytes(data)
        return response_json(handler, {'name':name}, 201)
    if method == 'GET' and path == '/admin/api/exports':
        entries = sorted((PRIVATE / 'exports').glob('*.png'), key=lambda item:item.stat().st_mtime, reverse=True)
        return response_json(handler, {'files':[{'name':item.name, 'saved':datetime.fromtimestamp(item.stat().st_mtime, timezone.utc).isoformat()} for item in entries[:20]]})
    if method == 'GET' and path.startswith('/admin/api/exports/'):
        name = path.removeprefix('/admin/api/exports/')
        if ASSET.fullmatch(name) and name.endswith('.png'):
            file = PRIVATE / 'exports' / name
            if file.is_file():
                return reply(handler, 200, file.read_bytes(), 'image/png', {'Content-Disposition':f'attachment; filename="{name}"'})
    if method == 'GET' and path.startswith('/admin/api/assets/'):

        name = path.removeprefix('/admin/api/assets/')
        if ASSET.fullmatch(name):
            asset = ROOT / 'card-news' / f'background-{name[5]}.png' if name.startswith('seed-') else PRIVATE / 'images' / name
            if asset.is_file():
                mime = next(mime for mime, ext in IMAGE_TYPES.items() if name.endswith('.'+ext))
                return reply(handler, 200, asset.read_bytes(), mime)
    return response_json(handler, {'error':'페이지를 찾을 수 없습니다.'}, 404)
