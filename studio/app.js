import { Editor } from './editor.js';
import { Grid } from './grid.js';
import { closeOverlays, flashStatus, initOverlays } from './overlays.js';
import { SourceEngine } from './sources.js';
import { BoardStore } from './store.js';
import { $, icon, plural } from './util.js';

const store = new BoardStore((saved) => (saved ? flashStatus('Saved', 'ok') : flashStatus('Save failed', 'crit')));
const engine = new SourceEngine(store.board.sources);
const editor = new Editor(store);
const grid = new Grid($('grid'), store, engine, {
  add: () => editor.openAdd(),
  edit: (id) => editor.openWidget(id),
  duplicate: (id) => editor.duplicate(id),
  remove: (id) => editor.remove(id),
});

let editing = false;

function renderBoard() {
  const { title, widgets, sources } = store.board;
  $('title').textContent = title;
  document.title = `${title} · Widget Studio`;
  $('count-chip').textContent = `${plural(widgets.length, 'widget')}, ${plural(sources.length, 'source')}`;
  grid.render();
}

function setEditing(on) {
  editing = on;
  document.body.classList.toggle('editing', on);
  $('btn-edit').setAttribute('aria-pressed', String(on));
  $('btn-edit').replaceChildren(icon(on ? 'check_circle' : 'edit'), on ? 'Done' : 'Edit layout');
  closeOverlays();
}

function tickBar() {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  $('date').textContent = now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

store.subscribe(({ type, widget }) => {
  if (type === 'widget') {
    grid.refresh(widget);
    return;
  }
  engine.setSources(store.board.sources);
  renderBoard();
});
engine.subscribe(() => {
  tickBar();
  grid.update();
});

initOverlays();
$('btn-edit').onclick = () => setEditing(!editing);
$('btn-add').onclick = () => editor.openAdd();
$('btn-sources').onclick = () => editor.openSources();
$('btn-board').onclick = () => editor.openBoard();

tickBar();
renderBoard();
