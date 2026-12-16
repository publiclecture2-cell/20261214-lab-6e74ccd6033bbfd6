"""Card-news files and editable text overlays."""
import json
from pathlib import Path
import re
from threading import Lock

from draft_worker import save

DIRECTORY = Path(__file__).resolve().parent / 'card-news'
DEFAULTS = DIRECTORY / 'cards.json'
EDITS = DIRECTORY / 'edits.json'
LOCK = Lock()
FILES = {
    'index.html': 'text/html',
    'editor.css': 'text/css',
    'editor.js': 'application/javascript',
    'html2canvas.min.js': 'application/javascript',
    'cards.json': 'application/json',
    **{f'background-{number}.png': 'image/png' for number in range(1, 5)},
}


def file(name):
    content_type = FILES.get(name)
    if content_type is None:
        return None
    path = DIRECTORY / name
    if not path.is_file():
        return None
    return (path.read_bytes() if content_type == 'image/png' else path.read_text(encoding='utf-8'), content_type)


def read_cards(path=DEFAULTS):
    return json.loads(path.read_text(encoding='utf-8'))


def current():
    return read_cards(EDITS if EDITS.is_file() else DEFAULTS)


def bounded(value, minimum, maximum):
    return type(value) is int and minimum <= value <= maximum


def update(data):
    templates = read_cards()
    if not isinstance(data, list) or len(data) != len(templates):
        raise ValueError('카드 네 장이 필요합니다.')
    for card, template in zip(data, templates):
        if not isinstance(card, dict) or card.get('image') != template['image']:
            raise ValueError('카드 배경을 확인해 주세요.')
        boxes = card.get('boxes')
        if not isinstance(boxes, list) or len(boxes) != len(template['boxes']):
            raise ValueError('글자 상자 목록을 확인해 주세요.')
        for box, original in zip(boxes, template['boxes']):
            if not isinstance(box, dict) or box.get('id') != original['id']:
                raise ValueError('글자 상자 이름을 확인해 주세요.')
            if not isinstance(box.get('text'), str) or len(box['text']) > 1500:
                raise ValueError('각 상자에 최대 1500자를 입력할 수 있습니다.')
            if not (bounded(box.get('width'), 120, 1080)
                    and bounded(box.get('x'), 0, 1080 - box['width'])
                    and bounded(box.get('y'), 0, 1919)
                    and bounded(box.get('size'), 18, 200)
                    and box.get('weight') in (400, 600, 800)
                    and box.get('align') in ('left', 'center', 'right')
                    and isinstance(box.get('color'), str)
                    and re.fullmatch('#[a-fA-F0-9]{6}', box['color'])):
                raise ValueError('글자 크기, 위치 또는 색상을 확인해 주세요.')
    with LOCK:
        save(EDITS, data)
