/*
 * Schema-driven forms. A field is { key, name, type, hint? } plus what its type
 * needs: text, textarea, number (min, max, step), toggle, select (options),
 * source, icon, or repeater (fields, itemLabel).
 */

import { button, el } from './util.js';

const ICON_IDS = [...document.querySelectorAll('symbol[id^="i-"]')].map((symbol) => symbol.id.slice(2));

function textInput(tag, value, onChange) {
  const input = el(tag);
  if (tag === 'input') input.type = 'text';
  input.value = value ?? '';
  input.oninput = () => onChange(input.value);
  return input;
}

function selectInput(options, value, onChange) {
  const input = el('select');
  for (const option of options) {
    const node = el('option', '', option.label);
    node.value = option.value;
    input.append(node);
  }
  input.value = value ?? '';
  input.oninput = () => onChange(input.value);
  return input;
}

/* An imported board may name an icon this build lacks: keep it selected instead of blanking it. */
function iconOptions(value) {
  const ids = value && !ICON_IDS.includes(value) ? [value, ...ICON_IDS] : ICON_IDS;
  return ids.map((id) => ({ value: id, label: id }));
}

const INPUTS = {
  text: (field, value, onChange) => textInput('input', value, onChange),
  textarea: (field, value, onChange) => textInput('textarea', value, onChange),
  select: (field, value, onChange) => selectInput(field.options, value, onChange),
  icon: (field, value, onChange) => selectInput(iconOptions(value), value, onChange),
  source: (field, value, onChange, sources) => selectInput(
    [{ value: '', label: '— none —' }, ...sources.map((source) => ({ value: source.id, label: source.label }))],
    value,
    onChange,
  ),
  number(field, value, onChange) {
    const input = el('input');
    input.type = 'number';
    if (field.step) input.step = field.step;
    if (field.min !== undefined) input.min = field.min;
    if (field.max !== undefined) input.max = field.max;
    input.value = value ?? '';
    input.placeholder = 'auto';
    input.oninput = () => {
      const parsed = input.value === '' ? null : Number(input.value);
      onChange(Number.isFinite(parsed) ? parsed : null);
    };
    return input;
  },
  toggle(field, value, onChange) {
    const input = el('input', 'switch');
    input.type = 'checkbox';
    input.checked = Boolean(value);
    input.oninput = () => onChange(input.checked);
    return input;
  },
};

function fieldRow(field, value, onChange, sources) {
  const row = el('label', field.type === 'toggle' ? 'field field-toggle' : 'field');
  row.append(el('span', 'field-name', field.name));
  if (field.hint) row.append(el('span', 'field-hint', field.hint));
  row.append(INPUTS[field.type](field, value, onChange, sources));
  return row;
}

function repeater(field, value, onChange, sources) {
  const block = el('div', 'repeater');
  const title = el('p', 'field-name', field.name);
  const items = Array.isArray(value) ? structuredClone(value).filter(Boolean) : [];
  const emit = () => onChange(structuredClone(items));

  const itemCard = (item, index) => {
    const card = el('div', 'repeater-item');
    for (const sub of field.fields) {
      card.append(fieldRow(sub, item[sub.key], (next) => {
        item[sub.key] = next;
        emit();
      }, sources));
    }
    card.append(button('btn btn-ghost btn-small', 'Remove', () => {
      items.splice(index, 1);
      emit();
      rebuild();
    }));
    return card;
  };

  const addButton = button('btn btn-small', `Add ${field.itemLabel.toLowerCase()}`, () => {
    items.push(Object.fromEntries(field.fields.map((sub) => [sub.key, ''])));
    emit();
    rebuild();
  });

  const rebuild = () => block.replaceChildren(title, ...items.map(itemCard), addButton);
  rebuild();
  return block;
}

/* Reads from `values` and reports edits as onChange(key, value): the caller owns the data. */
export function buildForm(schema, values, onChange, sources = []) {
  const form = el('div', 'form');
  for (const field of schema) {
    const build = field.type === 'repeater' ? repeater : fieldRow;
    form.append(build(field, values[field.key], (value) => onChange(field.key, value), sources));
  }
  return form;
}
