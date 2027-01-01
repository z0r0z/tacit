// tacit.js asks for a copy of a key that only this browser holds before it lists or sells with it, by showing #export-modal. On a page that has none, this is that
// ask: a sheet over the page, closed without the box ticked by every way out of it.
import { overlay } from '/trade/sheet.js?cb=222af970';
import { copySecret } from '/sign-in.js?cb=bae59c34';

export function mountExportDialog() {
  if (document.getElementById('export-modal')) return;
  const modal = document.createElement('div');
  modal.id = 'export-modal';
  modal.style.display = 'none';
  modal.innerHTML = `<span id="export-title" hidden></span><span id="export-reason" hidden></span>
    <p class="note">Your key is saved in this browser only, so clearing the browser’s data or losing this device loses it. Keep a copy somewhere private, like a password manager.</p>
    <p class="note" data-more hidden></p>
    <textarea id="export-key-text" aria-label="Your Tacit key" readonly rows="2" spellcheck="false" style="box-sizing:border-box;width:100%;padding:12px 14px;font:500 12.5px/1.5 var(--mono, monospace);color:var(--ink);background:var(--field);border:1px solid var(--hair-2);border-radius:12px;resize:none"></textarea>
    <label id="export-ack-label" style="align-items:center;gap:10px;min-height:44px;font-size:14px;cursor:pointer"><input type="checkbox" id="export-ack">I saved a copy</label>
    <div class="bsheet-actions"><button class="btn ghost" type="button" id="export-copy">Copy key</button><button class="btn" type="button" id="export-done">Continue</button></div>`;
  document.body.append(modal);
  const at = (id) => modal.querySelector(`#${id}`), box = at('export-ack'), copy = at('export-copy'), more = modal.querySelector('[data-more]');
  const shown = () => modal.style.display !== 'none';
  copy.addEventListener('click', () => copySecret(at('export-key-text').value).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Select it to copy'; }));
  let sheet = null;
  new MutationObserver(() => {
    if (shown() && !sheet) {
      copy.textContent = 'Copy key';
      more.textContent = /This key alone does not open .*$/.exec(at('export-reason').textContent)?.[0] || ''; more.hidden = !more.textContent;
      sheet = overlay({ title: 'Keep a copy of your key', slim: true, onClose() {
        sheet = null;
        document.body.append(modal);
        if (shown()) { box.checked = false; at('export-done').click(); }
      } });
      sheet.body.append(modal);
    } else if (!shown()) sheet?.close();
  }).observe(modal, { attributes: true, attributeFilter: ['style'] });
}
