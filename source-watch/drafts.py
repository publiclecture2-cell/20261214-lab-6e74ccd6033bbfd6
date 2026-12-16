from html import escape
import json
from pathlib import Path
import re


DIRECTORY = Path(__file__).resolve().parent / 'article-drafts'


def listing():
    entries = []
    for path in sorted(DIRECTORY.glob('*.json'), key=lambda file: file.stat().st_mtime_ns, reverse=True):
        if not re.fullmatch(r'[a-f0-9]{64}', path.stem):
            continue
        draft = json.loads(path.read_text(encoding='utf-8'))
        entries.append({'id': path.stem, 'title': draft['title'], 'published': draft['published']})
    return entries


def load(draft_id):
    if not re.fullmatch(r'[a-f0-9]{64}', draft_id):
        return None
    path = DIRECTORY / f'{draft_id}.json'
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding='utf-8'))


def detail(draft_id):
    draft = load(draft_id)
    if draft is None:
        return None
    paragraphs = ''.join(f'<p>{escape(p)}</p>' for p in draft['paragraphs'])
    questions = ''.join(f'<li>{escape(q)}</li>' for q in draft['questions'])
    title = escape(draft['title'])
    return f'''<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
body{{background:#f6f4ee;color:#192b25;font:17px/1.7 system-ui,sans-serif;margin:0}}
main{{max-width:760px;padding:32px 24px 64px;margin:auto}}
h1{{font-size:clamp(28px,6vw,44px);line-height:1.2}}
a{{color:#235a44;overflow-wrap:anywhere}}
.meta{{color:#4e6159}}
</style>
<main>
<a href="/newsroom#drafts">기사 초안 목록</a>
<h1>{title}</h1>
<p class="meta">자료 제공 {escape(draft['issuer'])} · 공개일 {escape(draft['published'])}</p>
{paragraphs}
<p>원문 <a href="{escape(draft['url'])}">{escape(draft['url'])}</a></p>
<h2>더 확인할 취재 질문</h2>
<ol>{questions}</ol>
</main>
</html>'''


def list_html(entries):
    if not entries:
        return '<p class="empty">저장된 초안이 없습니다.</p>'
    return '<ul>' + ''.join(
        f'<li><a href="/drafts/{row["id"]}">{escape(row["title"])}</a>'
        f'<small>{escape(row["published"])}</small></li>' for row in entries
    ) + '</ul>'
