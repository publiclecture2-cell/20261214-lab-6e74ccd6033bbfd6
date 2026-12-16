import concurrent.futures
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
import json
import re
import subprocess
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

KST = timezone(timedelta(hours=9), 'KST')
SOURCES = [
    ('seth', '세스 고딘 블로그', 'https://seths.blog/', 'https://seths.blog/feed/'),
    ('instagram', '손흥민 인스타그램', 'https://www.instagram.com/hm_son7/', None),
    ('youtube', '미스터비스트 유튜브', 'https://www.youtube.com/@MrBeast/videos',
     'https://www.youtube.com/feeds/videos.xml?channel_id=UCX6OQ3DkcsbYNE6H8uQQuVA'),
    ('x', '일론 머스크 X', 'https://x.com/elonmusk', None),
    ('seoul', '서울시 보도자료', 'https://www.seoul.go.kr/news/news_report.do', None),
    ('president', '청와대 브리핑', 'https://www.korea.kr/briefing/presidentList.do', None),
    ('whitehouse', '백악관 보도자료', 'https://www.whitehouse.gov/releases/', None),
    ('samsung', '삼성전자 보도자료', 'https://api.samsungmobilepress.com/press-releases/', None),
    ('finance', '재정경제부 보도자료', 'https://www.korea.kr/briefing/pressReleaseList.do?repCode=A00041&repCodeType=%EC%A0%95%EB%B6%80%EB%B6%80%EC%B2%98', None),
    ('dart', '삼성전자 공시 (DART)', 'https://dart.fss.or.kr/api/companyRSS.xml?crpCd=00126380', None),
]


class Text(HTMLParser):
    def __init__(self, markup):
        super().__init__()
        self.parts = []
        self.feed(markup)
        self.close()

    def handle_data(self, data):
        self.parts.append(data)


def plain(markup):
    return ' '.join(' '.join(Text(markup).parts).split())


def fetch(url):
    with urlopen(Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=15) as response:
        return response.read(5_000_000).decode(response.headers.get_content_charset() or 'utf-8-sig')


def item(title, published, url, **extra):
    parsed = urlsplit(url.strip())
    if not title.strip() or not published.strip() or parsed.scheme not in ('https', 'http') or not parsed.hostname:
        raise ValueError('제목·게시일·원문 주소 중 확인할 수 없는 항목이 있습니다.')
    return dict(title=title.strip(), published=published.strip(), url=url.strip(), **extra)


def xml_items(data, key):
    root = ET.fromstring(data)
    for element in root.iter():
        element.tag = element.tag.rsplit('}', 1)[-1]
    if key == 'youtube':
        return [item(node.findtext('title', ''), node.findtext('published', ''),
                     node.find('link[@rel="alternate"]').get('href', '')) for node in root.findall('entry')]
    return [item(node.findtext('title', ''), parsedate_to_datetime(node.findtext('pubDate', '')).isoformat(),
                 node.findtext('link', '')) for node in root.findall('./channel/item')]


def html_items(data, key, url):
    if key == 'instagram':
        if re.search(r'<title>[^<]*(?:login|log in|로그인)', data, re.I):
            raise ValueError('공개 주소가 로그인 화면을 반환했습니다.')
        raise ValueError('공개 응답에서 게시물과 게시일 목록을 확인할 수 없습니다.')
    if key == 'seoul':
        board = re.search(r'''(?:const|var|let)\s+bbsNo\s*=\s*["']?(\d+)''', data)
        if not board:
            raise ValueError('서울시 게시판 번호를 찾을 수 없습니다.')
        return [item(plain(title), date, urljoin(url, f'?bbsNo={board[1]}&nttNo={number}'))
                for number, title, date in re.findall(
                    r"""href="javascript:fnTbbsView\('(\d+)'\);"[^>]*>(.*?)</a>[^<]*(?:(?!</tr>).)*?<td>\s*(\d{4}-\d\d-\d\d)\s*</td>""",
                    data, re.S)]
    if key in ('president', 'finance'):
        path = 'presidentView' if key == 'president' else 'pressReleaseView'
        date_pattern = r'\d{4}[.-]\d\d[.-]\d\d'
        listings = []
        for fragment in re.findall(r'<(?:li|tr)\b[^>]*>((?:(?!<(?:li|tr)\b).)*?)</(?:li|tr)>', data, re.S):
            link = re.search(r'href="/briefing/' + path + r'\.do\?newsId=(\d+)[^"]*"', fragment)
            title = re.search(r'<strong[^>]*>(.*?)</strong>', fragment, re.S)
            date = re.search(r'<span(?: class="date")?>\s*(' + date_pattern + r')\s*</span>', fragment)
            if link and title and date:
                listings.append(item(plain(title[1]), date[1].replace('.', '-'),
                                     urljoin(url, f'/briefing/{path}.do?newsId={link[1]}')))
        return listings
    if key == 'whitehouse':
        return [item(plain(title), date, urljoin(url, link))
                for link, title, date in re.findall(
                    r'<h2[^>]*wp-block-post-title[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>\s*</h2>(?:(?!</li>).)*?<time datetime="([^"]+)"',
                    data, re.S)]
    if key == 'samsung':
        return [item(plain(title), datetime.strptime(plain(date), '%B %d, %Y').date().isoformat(), urljoin(url, link))
                for link, date, title in re.findall(
                    r'<a href="(/press-releases/[^"]+)"[^>]*class="contents"[^>]*>\s*<p class="date">(.*?)</p>\s*<p class="title">(.*?)</p>',
                    data, re.S)]
    raise ValueError('지원하지 않는 출처입니다.')


def central_x():
    result = subprocess.run(['lab-x-watch', 'elonmusk'], capture_output=True, text=True, timeout=20)
    data = json.loads(result.stdout)
    if result.returncode or data.get('status') != 'ready' or data.get('stale'):
        raise ValueError(f"중앙 수집 서버 상태: {data.get('status', '오류')}")
    checked = datetime.fromisoformat(data['checkedAt'].replace('Z', '+00:00'))
    if datetime.now(KST) - checked > timedelta(hours=2):
        raise ValueError('중앙 수집 결과가 2시간 넘게 갱신되지 않았습니다.')
    return [item(row['title'], row['published'], row['url'], text=row['text'])
            for row in data['items']], data['checkedAt']


def collect(source):
    key, _, url, feed = source
    try:
        if key == 'x':
            rows, checked_at = central_x()
        else:
            data = fetch(feed or url)
            rows = xml_items(data, key) if key in ('seth', 'youtube', 'dart') else html_items(data, key, url)
            checked_at = datetime.now(KST).isoformat(timespec='seconds')
        if not rows:
            raise ValueError('응답에서 게시물 목록을 확인할 수 없습니다.')
        unique = {row['url']: row for row in reversed(rows)}
        return {'checked_at': checked_at, 'items': list(reversed(unique.values()))}
    except (OSError, ValueError, AttributeError, KeyError, TypeError, ET.ParseError, subprocess.TimeoutExpired) as error:
        reason = str(error)
        if 'timed out' in reason.lower() or isinstance(error, subprocess.TimeoutExpired):
            reason = '출처 응답 시간이 초과되었습니다.'
        return {'checked_at': datetime.now(KST).isoformat(timespec='seconds'), 'error': reason}


def collect_all():
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(SOURCES)) as pool:
        return dict(zip((source[0] for source in SOURCES), pool.map(collect, SOURCES)))
