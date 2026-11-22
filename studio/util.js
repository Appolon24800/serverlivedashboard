const SVG_NS = 'http://www.w3.org/2000/svg';

export const $ = (id) => document.getElementById(id);
export const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
export const uid = (prefix) => `${prefix}${Math.random().toString(36).slice(2, 8)}`;
export const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(className, text, onClick) {
  const node = el('button', className, text);
  node.type = 'button';
  if (onClick) node.onclick = onClick;
  return node;
}

export function icon(name, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `ic ${className}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
