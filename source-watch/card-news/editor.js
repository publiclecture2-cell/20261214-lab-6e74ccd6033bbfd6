'use strict';

const get = (id) => document.getElementById(id);
const cardElement = get('card');
const viewport = get('viewport');
const controls = ['size', 'color', 'weight', 'align'];
const clone = (value) => structuredClone(value);
let defaults;
let cards;
let index = 0;
let editing = false;
let selected = null;
let undo = [];
let pointerStart;

function message(text) {
  get('status').textContent = text;
}

function snapshot() {
  undo.push({cards: clone(cards), index, selected});
  if (undo.length > 80) undo.shift();
  get('undo').disabled = false;
}

function updateStyle(box, element) {
  Object.assign(element.style, {
    left: box.x + 'px', top: box.y + 'px', width: box.width + 'px',
    fontSize: box.size + 'px', color: box.color, fontWeight: box.weight, textAlign: box.align
  });
}

function selectedBox() {
  return editing ? cards[index].boxes.find((box) => box.id === selected) : null;
}

function syncControls() {
  const box = selectedBox();
  get('style').disabled = !box;
  if (!box) return;
  for (const field of controls) get(field).value = box[field];
}

function select(id) {
  selected = id;
  for (const element of cardElement.children) {
    const active = editing && element.dataset.box === id;
    element.classList.toggle('selected', active);
    for (const handle of element.querySelectorAll('.handle')) handle.hidden = !active;
  }
  syncControls();
}

function scale() {
  cardElement.style.transform = 'scale(' + viewport.clientWidth / 1080 + ')';
}

function drag(event, box, element, resize) {
  if (!editing || event.button !== 0) return;
  event.stopPropagation();
  event.preventDefault();
  select(box.id);
  const target = event.currentTarget;
  const pixelRatio = viewport.clientWidth / 1080;
  const startX = event.clientX, startY = event.clientY;
  const {x, y, width} = box;
  let moved = false;
  target.setPointerCapture(event.pointerId);
  function onMove(e) {
    const dx = Math.round((e.clientX - startX) / pixelRatio);
    const dy = Math.round((e.clientY - startY) / pixelRatio);
    if (!moved && Math.hypot(dx,dy) < 5) return;
    if (!moved) snapshot();
    moved = true;
    if (resize) box.width = Math.max(120, Math.min(1080 - box.x, width + dx));
    else {
      box.x = Math.max(0, Math.min(1080 - width, x + dx));
      const bottom = Math.max(0, 1920 - element.offsetHeight);
      box.y = Math.max(0, Math.min(bottom, y + dy));
    }
    updateStyle(box, element);
  }
  target.addEventListener('pointermove', onMove);
  target.addEventListener('lostpointercapture', () => {
    target.removeEventListener('pointermove', onMove);
    if (moved) message('수정했습니다. 저장을 누르면 파일에 반영됩니다.');
  }, {once: true});
}

function build(stage, data, interactive) {
  stage.replaceChildren();
  stage.style.backgroundImage = 'url("/card-news/' + data.image + '")';
  for (const box of data.boxes) {
    const element = document.createElement('div');
    element.className = 'box';
    element.dataset.box = box.id;
    updateStyle(box, element);
    const copy = document.createElement('div');
    copy.className = 'copy';
    copy.textContent = box.text;
    element.append(copy);
    if (interactive) {
      copy.contentEditable = 'plaintext-only';
      copy.spellcheck = false;
      copy.setAttribute('aria-label', {kicker:'머리글',title:'제목',key:'핵심 문구',body:'본문',credit:'삽화 표시',source:'출처'}[box.id]);
      let started = false;
      copy.addEventListener('focus', () => { started = false; select(box.id); });
      copy.addEventListener('beforeinput', (event) => {
        if (event.inputType === 'historyUndo') {
          event.preventDefault();
          undoLast();
        } else if (!started) {
          snapshot();
          started = true;
        }
      });
      copy.addEventListener('input', () => {
        box.text = copy.innerText.replace(/\r/g, '');
        message('수정했습니다. 저장을 누르면 파일에 반영됩니다.');
      });
      element.addEventListener('pointerdown', (event) => {
        if (event.target === element) drag(event, box, element, false);
      });
      for (const type of ['move','resize']) {
        const handle = document.createElement('button');
        handle.className = 'handle ' + type;
        handle.type = 'button';
        handle.setAttribute('aria-label', type === 'move' ? '상자 이동' : '너비 조절');
        if (type === 'move') handle.textContent = '↔ 이동';
        handle.addEventListener('pointerdown', (event) => drag(event, box, element, type === 'resize'));
        element.append(handle);
      }
    }
    stage.append(element);
  }
}

function render() {
  build(cardElement, cards[index], editing);
  select(selected);
  get('mode').setAttribute('aria-pressed', editing);
  get('mode').textContent = editing ? '편집 닫기' : '편집';
  get('page-number').textContent = (index + 1) + ' / ' + cards.length;
  get('prev').disabled = index === 0;
  get('next').disabled = index === cards.length - 1;
  scale();
}

function movePage(delta) {
  const next = Math.min(cards.length - 1, Math.max(0, index + delta));
  if (next === index) return;
  index = next;
  selected = null;
  render();
}

function undoLast() {
  const previous = undo.pop();
  if (!previous) return;
  ({cards, index, selected} = previous);
  get('undo').disabled = undo.length === 0;
  render();
  message('직전 수정을 되돌렸습니다.');
}

for (const field of controls) {
  get(field).addEventListener('change', (event) => {
    const box = selectedBox();
    if (!box) return;
    const value = ['size','weight'].includes(field) ? Number(event.target.value) : event.target.value;
    if (field === 'size' && !(value >= 18 && value <= 200)) {
      syncControls();
      return;
    }
    snapshot();
    box[field] = value;
    updateStyle(box, cardElement.querySelector('[data-box="' + selected + '"]'));
    message('수정했습니다. 저장을 누르면 파일에 반영됩니다.');
  });
}

async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error('서버 응답 ' + response.status);
  return response.json();
}

async function saveCards() {
  get('save').disabled = true;
  try {
    await request('/api/card-news', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(cards)});
    message('저장했습니다.');
  } catch (error) {
    message('저장 중 오류가 발생했습니다. ' + error.message);
  } finally {
    get('save').disabled = false;
  }
}

async function download() {
  const number = index + 1;
  const data = clone(cards[index]);
  const exportCard = document.createElement('div');
  exportCard.className = 'card';
  Object.assign(exportCard.style, {position:'absolute', left:'0', top:(window.scrollY + window.innerHeight + 20) + 'px'});
  build(exportCard, data, false);
  document.body.append(exportCard);
  get('download').disabled = true;
  try {
    const image = new Image();
    image.src = '/card-news/' + data.image;
    await Promise.all([image.decode(), document.fonts.ready]);
    const canvas = await html2canvas(exportCard, {width:1080, height:1920, scale:1, logging:false, backgroundColor:null});
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG 생성 실패');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '동네일보-따릉이-' + number + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    message(number + '장 PNG를 다운로드했습니다.');
  } catch (error) {
    message('다운로드 중 오류가 발생했습니다. ' + error.message);
  } finally {
    exportCard.remove();
    get('download').disabled = false;
  }
}

async function initialize() {
  [defaults, cards] = await Promise.all([request('/card-news/cards.json'), request('/api/card-news')]);
  get('prev').onclick = () => movePage(-1);
  get('next').onclick = () => movePage(1);
  get('mode').onclick = () => { editing = !editing; selected = null; render(); };
  get('undo').onclick = undoLast;
  get('reset').onclick = () => {
    snapshot();
    cards[index] = clone(defaults[index]);
    selected = null;
    render();
    message('이 카드를 처음 배치로 돌렸습니다. 저장하면 파일에 반영됩니다.');
  };
  get('save').onclick = saveCards;
  get('download').onclick = download;
  viewport.addEventListener('pointerdown', (event) => {
    if (!editing) pointerStart = [event.clientX,event.clientY];
  });
  viewport.addEventListener('pointerup', (event) => {
    if (!pointerStart || editing) return;
    const dx = event.clientX - pointerStart[0], dy = event.clientY - pointerStart[1];
    if (Math.abs(dx) > 38 && Math.abs(dx) > Math.abs(dy)) movePage(dx < 0 ? 1 : -1);
    pointerStart = null;
  });
  viewport.addEventListener('pointercancel', () => { pointerStart = null; });
  new ResizeObserver(scale).observe(viewport);
  render();
}

initialize().catch((error) => message('카드를 열 수 없습니다. ' + error.message));
