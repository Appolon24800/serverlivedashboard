import { $ } from './util.js';

const STATUS_MS = 1600;
const TOAST_MS = 2200;

let statusTimer = 0;
let toastTimer = 0;
let settleConfirm = null;

export function flashStatus(text, state) {
  const status = $('status');
  status.dataset.state = state;
  $('status-text').textContent = text;
  status.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.hidden = true; }, STATUS_MS);
}

export function toast(text) {
  const node = $('toast');
  node.textContent = text;
  node.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('on'), TOAST_MS);
}

export function closeOverlays() {
  settleConfirm?.(false);
  document.querySelectorAll('.sheet.on').forEach((sheet) => sheet.classList.remove('on'));
  $('scrim').classList.remove('on');
  $('add-dialog').hidden = true;
}

export function openSheet(id) {
  closeOverlays();
  $(id).classList.add('on');
  $('scrim').classList.add('on');
}

export function openDialog(id) {
  closeOverlays();
  $(id).hidden = false;
  $('scrim').classList.add('on');
}

/* Opens above whatever is showing, and resolves false if it gets dismissed. */
export function confirmDialog(message, confirmLabel = 'Confirm') {
  settleConfirm?.(false);
  $('confirm-message').textContent = message;
  $('confirm-ok').textContent = confirmLabel;
  $('confirm').hidden = false;
  return new Promise((resolve) => {
    settleConfirm = (result) => {
      settleConfirm = null;
      $('confirm').hidden = true;
      resolve(result);
    };
  });
}

export function initOverlays() {
  $('scrim').onclick = closeOverlays;
  $('confirm-ok').onclick = () => settleConfirm?.(true);
  $('confirm-cancel').onclick = () => settleConfirm?.(false);
  $('add-dialog').onclick = (event) => {
    if (event.target === event.currentTarget) closeOverlays();
  };
  document.querySelectorAll('[data-close]').forEach((node) => { node.onclick = closeOverlays; });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeOverlays();
  });
}
