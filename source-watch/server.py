from datetime import datetime, timedelta
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread
import time
import sys

from collector import KST, SOURCES, collect_all
import drafts
import card_news
import admin_cards
import planning

ROOT = Path(__file__).resolve().parent
TEMPLATE = ROOT / 'index.html'
PUBLIC = ROOT.parent / 'newsroom-public'
INSTALL_FILES = {
    '/install.html': 'text/html',
    '/manifest.json': 'application/manifest+json',
    '/install-qr.png': 'image/png',
    '/icon-192.png': 'image/png',
    '/icon-512.png': 'image/png',
}


def next_check(now):
    candidate = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    if candidate.hour < 9:
        return candidate.replace(hour=9)
    if candidate.hour > 21:
        return (candidate + timedelta(days=1)).replace(hour=9)
    return candidate


def write_json(path, data):
    temp = path.with_suffix('.tmp')
    with temp.open('w', encoding='utf-8') as file:
        json.dump(data, file, ensure_ascii=False, indent=2)
        file.flush()
        os.fsync(file.fileno())
    temp.replace(path)


def read_state(directory):
    path = directory / 'state.json'
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}


def read_log(directory):
    path = directory / 'new-items.jsonl'
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_bytes().splitlines(keepends=True)
            if line.endswith(b'\n')]


def record(directory, results):
    state = read_state(directory)
    log = directory / 'new-items.jsonl'
    logged = {(row['source'], row['url']) for row in read_log(directory)}
    additions = []
    for source, _, _, _ in SOURCES:
        if source not in results:
            continue
        result = results[source]
        current = state.setdefault(source, {})
        current['last_attempt'] = result['checked_at']
        current['error'] = result.get('error')
        if current['error']:
            continue
        rows = result['items']
        seen = set(current.get('seen', []))
        if 'last_success' in current:
            for row in reversed(rows):
                url = row['url']
                if url not in seen and (source, url) not in logged:
                    additions.append(dict(row, source=source, detected_at=datetime.now(KST).isoformat()))
                    logged.add((source, url))
        current.update(last_success=result['checked_at'], items=rows,
                       seen=sorted(seen | {row['url'] for row in rows}))
    with log.open('a+b') as file:
        file.seek(0)
        existing = file.read()
        if existing and not existing.endswith(b'\n'):
            file.truncate(existing.rfind(b'\n') + 1)
        for row in additions:
            file.write((json.dumps(row, ensure_ascii=False) + '\n').encode())
        file.flush()
        os.fsync(file.fileno())
    write_json(directory / 'state.json', state)
    return len(additions)


def run_check():
    results = collect_all()
    count = record(ROOT, results)
    successful = sum('error' not in result for result in results.values())
    print(f'{datetime.now(KST).isoformat()} 수집 {successful}/{len(results)}, 새 글 {count}건', flush=True)


def scheduler():
    scheduled = next_check(datetime.now(KST))
    if not (ROOT / 'state.json').exists():
        run_check()
    while True:
        now = datetime.now(KST)
        if now >= scheduled:
            scheduled = next_check(now)
            run_check()
        else:
            time.sleep(min(30, (scheduled - now).total_seconds()))


def display_time(value):
    if not value:
        return '—'
    clock = datetime.fromisoformat(value).astimezone(KST)
    return clock.strftime('%Y-%m-%d %H:%M:%S KST')


def item_list(rows, names=None):
    if not rows:
        return '<p class="empty">표시할 글이 없습니다.</p>'
    items = []
    projects = {entry['original_url']: entry for entry in planning.listing()} if names else {}
    for row in rows:
        source = f" · {escape(names[row['source']])}" if names else ''
        project = projects.get(row['url'])
        followup = f' · <a href="/planning/{project["id"]}">기획기사</a>' if project else ''
        if names:
            followup = f'<span data-original="{escape(row["url"])}">{followup}</span>'
        items.append(
            f'<li><a href="{escape(row["url"])}">{escape(row["title"])}</a>'
            f'<small>{escape(row["published"])}{source}{followup}</small></li>'
        )
    return '<ul>' + ''.join(items) + '</ul>'


def homepage():
    projects = planning.listing()
    if projects:
        entries = []
        for project in projects:
            article_id = project['id']
            saved = planning.article(article_id)
            asset = saved.get('photo_file') or saved.get('graph_file')
            preview = ''
            if asset:
                caption = (saved['photo'] if saved.get('photo_file') else saved['graph'])['caption']
                preview = f'<img src="/planning/{article_id}/{escape(asset)}" alt="{escape(caption)}" loading="lazy">'
            entries.append(f'<li><a href="/planning/{article_id}">{preview}<h3>{escape(project["title"])}</h3></a>'
                           f'<p>{escape(saved["lead"])}</p></li>')
        features = '<ul>' + ''.join(entries) + '</ul>'
    else:
        features = '<p class="empty">등록된 기획기사가 없습니다.</p>'
    names = {key: name for key, name, *_ in SOURCES}
    sources = item_list(list(reversed(read_log(ROOT)[-12:])), names)
    return ((ROOT / 'home.html').read_text(encoding='utf-8')
            .replace('%%FEATURES%%', features).replace('%%SOURCES%%', sources))


def dashboard():
    state = read_state(ROOT)
    names = {key: name for key, name, *_ in SOURCES}
    cards = []
    for key, name, url, _ in SOURCES:
        entry = state.get(key, {})
        rows = entry.get('items', [])
        error = entry.get('error')
        status = '확인 실패' if error else ('수집 완료' if rows else '확인 대기')
        style = 'failed' if error else ('ready' if rows else 'pending')
        detail = f'<p class="reason">{escape(error)}</p>' if error else ''
        cards.append(f'''
          <article>
            <div class="card-head"><h3><a href="{escape(url)}">{escape(name)}</a></h3>
              <span class="status {style}">{status}</span></div>
            {detail}
            <dl><div><dt>최근 확인</dt><dd>{display_time(entry.get('last_attempt'))}</dd></div>
                <div><dt>마지막 성공</dt><dd>{display_time(entry.get('last_success'))}</dd></div></dl>
            <details><summary>마지막으로 읽은 목록 · {len(rows)}건</summary>{item_list(rows)}</details>
          </article>''')
    logged = read_log(ROOT)
    next_time = next_check(datetime.now(KST)).strftime('%m월 %d일 %H:%M')
    return (TEMPLATE.read_text(encoding='utf-8')
            .replace('%%NEXT%%', next_time)
            .replace('%%SOCIAL%%', ''.join(cards[:4]))
            .replace('%%RELEASES%%', ''.join(cards[4:]))
            .replace('%%COUNT%%', str(len(logged)))
            .replace('%%NEW%%', item_list(list(reversed(logged[-30:])), names))
            .replace('%%DRAFTS%%', drafts.list_html(drafts.listing())))


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if admin_cards.serve(self):
            return
        if self.path == '/':
            self.respond(homepage(), 'text/html')
        elif self.path == '/api/card-news':
            self.json_response(card_news.current())
        elif self.path == '/card-news' or self.path.startswith('/card-news/'):
            asset = card_news.file(self.path.removeprefix('/card-news').lstrip('/') or 'index.html')
            if asset:
                self.respond(*asset)
            else:
                self.send_error(404)
        elif self.path in INSTALL_FILES:
            path = PUBLIC / self.path.removeprefix('/')
            if path.is_file():
                content_type = INSTALL_FILES[self.path]
                body = path.read_bytes() if content_type == 'image/png' else path.read_text(encoding='utf-8')
                self.respond(body, content_type)
            else:
                self.send_error(404)
        elif self.path in ('/newsroom', '/newsroom/'):
            self.respond(dashboard(), 'text/html')
        elif self.path == '/api/drafts':
            self.respond(json.dumps(drafts.listing(), ensure_ascii=False), 'application/json')
        elif self.path == '/api/planning':
            self.json_response({'direction': planning.direction(), 'articles': planning.listing(),
                                'jobs': planning.jobs()})
        elif self.path.startswith('/planning/'):
            parts = self.path.removeprefix('/planning/').split('/')
            if len(parts) == 1:
                page = planning.detail(parts[0])
                if page:
                    self.respond(page, 'text/html')
                    return
            elif len(parts) == 2:
                asset = planning.asset(*parts)
                if asset:
                    self.respond(*asset)
                    return
            self.send_error(404)
        elif self.path.startswith('/drafts/'):
            page = drafts.detail(self.path.removeprefix('/drafts/'))
            if page is None:
                self.send_error(404)
            else:
                self.respond(page, 'text/html')
        else:
            self.send_error(404)

    def do_POST(self):
        if admin_cards.serve(self):
            return
        if self.path == '/api/card-news':
            if self.headers.get('Sec-Fetch-Site') in ('cross-site', 'same-site') or not admin_cards.logged_in(self):
                self.json_response({'error': '관리자 로그인 후 저장할 수 있습니다.'}, 401)
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if self.headers.get_content_type() != 'application/json' or not 0 < length <= 120000:
                    raise ValueError('요청 형식을 확인해 주세요.')
                card_news.update(json.loads(self.rfile.read(length)))
            except ValueError as error:
                self.json_response({'error': str(error)}, 400)
            else:
                self.json_response({'ok': True})
            return
        if self.path not in ('/api/planning/direction', '/api/planning/start'):
            self.send_error(404)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if self.headers.get_content_type() != 'application/json' or not 0 < length <= 12000:
                raise ValueError('요청 형식을 확인해 주세요.')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError('요청 형식을 확인해 주세요.')
            if self.path.endswith('/direction'):
                planning.set_direction(data.get('direction'))
            else:
                article_id = data.get('id')
                if not isinstance(article_id, str) or not planning.ID.fullmatch(article_id):
                    raise LookupError('기사 초안을 찾을 수 없습니다.')
                planning.enqueue(article_id)
        except LookupError as error:
            self.json_response({'error': str(error)}, 404)
        except (ValueError, UnicodeError) as error:
            self.json_response({'error': str(error)}, 400)
        else:
            self.json_response({'ok': True}, 202)

    def do_PUT(self):
        if not admin_cards.serve(self):
            self.send_error(404)

    def do_DELETE(self):
        if not admin_cards.serve(self):
            self.send_error(404)

    def json_response(self, data, status=200):
        self.respond(json.dumps(data, ensure_ascii=False), 'application/json', status)

    def respond(self, content, content_type, status=200):
        body = content.encode('utf-8') if isinstance(content, str) else content
        self.send_response(status)
        self.send_header('Content-Type', content_type + ('; charset=utf-8' if isinstance(content, str) else ''))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    with ThreadingHTTPServer(('0.0.0.0', 8080), Handler) as server:
        Thread(target=scheduler, daemon=True).start()
        if '--draft-worker' in sys.argv:
            from draft_worker import watch
            Thread(target=watch, daemon=True).start()
        if '--planning-worker' in sys.argv:
            Thread(target=planning.watch, daemon=True).start()
        print('Newsroom listening on 0.0.0.0:8080', flush=True)
        server.serve_forever()
