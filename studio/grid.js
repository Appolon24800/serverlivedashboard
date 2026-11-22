import { button, el, icon } from './util.js';
import { widgetType } from './widgets.js';

const TOOLS = [
  { tool: 'drag', icon: 'drag_indicator', label: 'Drag to move' },
  { tool: 'edit', icon: 'edit', label: 'Edit' },
  { tool: 'duplicate', icon: 'content_copy', label: 'Duplicate' },
  { tool: 'remove', icon: 'delete', label: 'Remove' },
];

function widgetHead(widget, type, engine) {
  const label = el('h2', 'label');
  label.append(icon(widget.icon || type.icon), el('span', '', widget.title ?? ''));
  const head = el('div', 'head');
  head.append(label);
  const source = engine.get(widget.source);
  if (source && source.def.label !== widget.title) head.append(el('span', 'head-note', source.def.label));
  return head;
}

function unknownBody(widget) {
  const label = el('h2', 'label');
  label.append(icon('warning'), el('span', '', 'Unknown widget'));
  const head = el('div', 'head');
  head.append(label);
  return [head, el('p', 'value-note', `Type “${widget.type}” is not installed.`)];
}

function widgetTools(editable) {
  const tools = el('div', 'w-tools');
  for (const { tool, icon: name, label } of TOOLS) {
    if (tool === 'edit' && !editable) continue;
    const node = button(tool === 'drag' ? 'tbtn w-handle' : 'tbtn');
    node.dataset.tool = tool;
    node.title = label;
    node.setAttribute('aria-label', label);
    node.append(icon(name));
    tools.append(node);
  }
  return tools;
}

export class Grid {
  /* actions: { add(), edit(id), duplicate(id), remove(id) } */
  constructor(root, store, engine, actions) {
    this.root = root;
    this.store = store;
    this.engine = engine;
    this.actions = actions;
    this.mounts = [];
    this.armed = null;
    this.dragId = null;

    root.addEventListener('click', (event) => this.onClick(event));
    root.addEventListener('dblclick', (event) => this.onDoubleClick(event));
    root.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    window.addEventListener('pointerup', () => this.disarm());
    root.addEventListener('dragstart', (event) => this.onDragStart(event));
    root.addEventListener('dragover', (event) => this.onDragOver(event));
    root.addEventListener('dragleave', (event) => event.target.closest('.widget')?.classList.remove('drop-before', 'drop-after'));
    root.addEventListener('drop', (event) => this.onDrop(event));
    root.addEventListener('dragend', () => this.endDrag());
  }

  mount(widget) {
    const type = widgetType(widget.type);
    const article = el('article', type ? `panel widget w-${type.id}` : 'panel widget');
    article.dataset.id = widget.id;
    article.setAttribute('aria-label', widget.title || type?.name || widget.type);
    article.style.setProperty('--c', widget.span);
    article.style.setProperty('--r', widget.rows);

    const mounted = { widget, article, update: null, disposers: [] };
    if (type) {
      if (!type.headless) article.append(widgetHead(widget, type, this.engine));
      const body = el('div', 'w-body');
      article.append(body);
      const onDispose = (dispose) => mounted.disposers.push(dispose);
      mounted.update = type.render(body, widget, { engine: this.engine, onDispose }) ?? null;
      mounted.update?.();
    } else {
      article.append(...unknownBody(widget));
    }
    article.append(widgetTools(Boolean(type)));
    return mounted;
  }

  unmount(mounted) {
    mounted.disposers.forEach((dispose) => dispose());
  }

  render() {
    const { columns, rowHeight, widgets } = this.store.board;
    this.mounts.forEach((mounted) => this.unmount(mounted));
    this.mounts = widgets.map((widget) => this.mount(widget));
    this.root.style.setProperty('--row', `${rowHeight}rem`);
    this.root.style.setProperty('--cols', columns);
    if (this.mounts.length) {
      this.root.replaceChildren(...this.mounts.map((mounted) => mounted.article));
    } else {
      const empty = el('div', 'empty');
      empty.append(el('p', '', 'This board is empty.'), button('btn btn-primary', 'Add a widget', () => this.actions.add()));
      this.root.replaceChildren(empty);
    }
  }

  refresh(widget) {
    const index = this.mounts.findIndex((mounted) => mounted.widget === widget);
    if (index < 0) return;
    const previous = this.mounts[index];
    this.unmount(previous);
    this.mounts[index] = this.mount(widget);
    previous.article.replaceWith(this.mounts[index].article);
  }

  update() {
    for (const { update } of this.mounts) update?.();
  }

  onClick(event) {
    const tool = event.target.closest('[data-tool]');
    if (tool) this.actions[tool.dataset.tool]?.(tool.closest('.widget').dataset.id);
  }

  onDoubleClick(event) {
    if (event.target.closest('.w-tools')) return;
    const article = event.target.closest('.widget');
    if (article) this.actions.edit(article.dataset.id);
  }

  /* Only the handle makes a widget draggable, so text and links inside it stay usable. */
  onPointerDown(event) {
    const handle = event.target.closest('.w-handle');
    if (!handle) return;
    this.armed = handle.closest('.widget');
    this.armed.draggable = true;
  }

  disarm() {
    if (this.armed) this.armed.draggable = false;
    this.armed = null;
  }

  onDragStart(event) {
    if (!this.armed || event.target !== this.armed) return;
    this.dragId = this.armed.dataset.id;
    event.dataTransfer.setData('text/plain', this.dragId);
    event.dataTransfer.effectAllowed = 'move';
    this.armed.classList.add('dragging');
  }

  onDragOver(event) {
    if (!this.dragId) return;
    const target = event.target.closest('.widget');
    if (target?.dataset.id === this.dragId) return;
    event.preventDefault();
    this.clearDropMarkers();
    if (!target) return;
    const { left, width } = target.getBoundingClientRect();
    target.classList.add(event.clientX < left + width / 2 ? 'drop-before' : 'drop-after');
  }

  onDrop(event) {
    if (!this.dragId) return;
    event.preventDefault();
    const target = event.target.closest('.widget');
    const before = target?.classList.contains('drop-before') ?? false;
    const id = this.dragId;
    /* The re-render detaches the dragged node, so its dragend never reaches the grid. */
    this.endDrag();
    this.store.moveWidget(id, target?.dataset.id ?? null, before);
  }

  endDrag() {
    this.armed?.classList.remove('dragging');
    this.disarm();
    this.dragId = null;
    this.clearDropMarkers();
  }

  clearDropMarkers() {
    this.root.querySelectorAll('.drop-before, .drop-after').forEach((node) => node.classList.remove('drop-before', 'drop-after'));
  }
}
