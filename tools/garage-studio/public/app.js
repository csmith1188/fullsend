// Main entrypoint for Full Send Advanced Garage Studio

import { reloadPartsCatalog } from '/shared/parts-data.js';
import { reloadVehicleTemplates } from '/shared/vehicle-templates.js';
import { initTemplateEditor } from './template-editor.js';
import { initPartBrowser } from './part-browser.js';

const toastEl = document.getElementById('toast');
const statusPill = document.getElementById('status-pill');
let toastTimer = null;

export function showToast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.classList.toggle('error', Boolean(isError));
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 3200);
}

export function setStatus(text) {
  statusPill.textContent = text;
}

const templateEditor = initTemplateEditor({ showToast, setStatus });
const partBrowser = initPartBrowser({
  showToast,
  setStatus,
  onPartsChanged: async () => {
    await reloadPartsCatalog(String(Date.now()));
    templateEditor.refreshCatalog();
  },
});

// Tab navigation
const tabBtns = document.querySelectorAll('.tab-btn');
const viewTemplates = document.getElementById('view-templates');
const viewParts = document.getElementById('view-parts');

function setActiveTab(tab) {
  tabBtns.forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  viewTemplates.classList.toggle('hidden', tab !== 'templates');
  viewParts.classList.toggle('hidden', tab !== 'parts');
}

tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
});

document.getElementById('btn-reload-all').addEventListener('click', async () => {
  try {
    setStatus('Reloading...');
    const bust = String(Date.now());
    await reloadPartsCatalog(bust);
    await reloadVehicleTemplates(bust);
    await Promise.all([templateEditor.loadFromServer(), partBrowser.loadFromServer()]);
    setStatus('Reloaded from disk');
    showToast('Reloaded parts and vehicle templates from disk');
  } catch (err) {
    setStatus('Reload error');
    showToast(`Reload failed: ${err.message}`, true);
  }
});

// Initial load
(async () => {
  try {
    setStatus('Loading...');
    await Promise.all([templateEditor.loadFromServer(), partBrowser.loadFromServer()]);
    setStatus('Ready');
  } catch (err) {
    setStatus('Load error');
    showToast(`Failed to initialize Garage Studio: ${err.message}`, true);
  }
})();
