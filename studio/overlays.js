import { $ } from './util.js';

const STATUS_MS = 1600;
const TOAST_MS = 2200;

let statusTimer = 0;
let toastTimer = 0;
let settleConfirm = null;
let activeOverlay = null;
let returnFocus = null;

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
  if (!activeOverlay) return;
  document.querySelectorAll('.sheet.on').forEach((sheet) => sheet.classList.remove('on'));
  $('scrim').classList.remove('on');
  $('add-dialog').hidden = true;
  $('studio-app').inert = false;
  activeOverlay = null;
  (returnFocus?.isConnected ? returnFocus : $('btn-edit')).focus();
  returnFocus = null;
}

function showOverlay(id, show) {
  const previousFocus = activeOverlay ? returnFocus : document.activeElement;
  closeOverlays();
  activeOverlay = $(id);
  returnFocus = previousFocus;
  show(activeOverlay);
  $('scrim').classList.add('on');
  $('studio-app').inert = true;
  activeOverlay.querySelector('[data-close]').focus();
}

export function openSheet(id) {
  showOverlay(id, (sheet) => sheet.classList.add('on'));
}

export function openDialog(id) {
  showOverlay(id, (dialog) => { dialog.hidden = false; });
}

/* Opens above whatever is showing, and resolves false if it gets dismissed. */
export function confirmDialog(message, confirmLabel = 'Confirm') {
  settleConfirm?.(false);
  const previousFocus = document.activeElement;
  $('confirm-message').textContent = message;
  $('confirm-ok').textContent = confirmLabel;
  $('confirm').hidden = false;
  if (activeOverlay) activeOverlay.inert = true;
  $('confirm-cancel').focus();
  return new Promise((resolve) => {
    settleConfirm = (result) => {
      settleConfirm = null;
      $('confirm').hidden = true;
      if (activeOverlay) activeOverlay.inert = false;
      previousFocus?.focus();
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
    if (event.key !== 'Escape') return;
    if (settleConfirm) settleConfirm(false);
    else closeOverlays();
  });
}
