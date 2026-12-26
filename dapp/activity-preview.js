const statuses = {
  confirmed: ['Confirmed', 'ok'],
  settled: ['Settled', 'ok'],
  proven: ['Proved', 'ok'],
  failed: ['Failed', 'error'],
  stale: ['Status unknown', 'neutral'],
  unknown: ['Status unknown', 'neutral'],
};
// (made when a date is first written: making one loads the browser's locale data, and most visits write none)
let shortF, fullF;
const shortDate = () => (shortF ||= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }));
const fullDate = () => (fullF ||= new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }));

function statusOf(item, inProgress) {
  if (!inProgress) return statuses[item.status] || ['View history', 'neutral'];
  if (item.status === 'proving') return ['Proving', 'live'];
  return [item.hash && ['pending', 'sending'].includes(item.status) ? 'Submitted' : 'In progress', 'live'];
}

export function mountActivityPreview(root, { onOpen, controls, showHeading = true } = {}) {
  const doc = root.ownerDocument;
  const href = new URL('/activity-preview.css?cb=456a0e30', import.meta.url).href;
  if (!doc.head.querySelector('link[data-activity-preview]')) {
    const link = Object.assign(doc.createElement('link'), { rel: 'stylesheet', href });
    link.dataset.activityPreview = '';
    doc.head.append(link);
  }

  const clock = '<span class="activity-preview-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 1 3 6m-3-2v-4h4m4-5v5l3 2"/></svg></span>';
  const arrow = '<svg class="activity-preview-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h14"/><path d="M13 6l6 6-6 6"/></svg>';
  const empty = doc.createElement('div');
  empty.className = 'activity-preview-empty';
  empty.hidden = true;
  empty.innerHTML = `${clock}<span>No activity yet</span>`;

  const button = doc.createElement('button');
  button.className = 'activity-preview';
  button.type = 'button';
  button.hidden = true;
  button.setAttribute('aria-haspopup', 'dialog');
  if (controls) button.setAttribute('aria-controls', controls);
  button.innerHTML = `
    ${clock}
    <span class="activity-preview-copy" aria-live="polite">
      <span class="activity-preview-label"></span>
      <small class="activity-preview-status"></small>
    </span>
    <span class="activity-preview-end">
      <time class="activity-preview-date" hidden></time>
      ${arrow}
    </span>`;
  if (onOpen) button.addEventListener('click', onOpen);
  root.replaceChildren(empty, button);
  if (showHeading) {
    const heading = doc.createElement('h3');
    heading.className = 'activity-preview-heading';
    heading.textContent = 'Recent activity';
    root.prepend(heading);
  }

  const get = (name) => button.querySelector('.activity-preview-' + name);
  const label = get('label'), status = get('status'), date = get('date');
  let previous = '';

  return {
    update(item, { inProgress = false } = {}) {
      const [word, tone] = item ? statusOf(item, inProgress) : ['', 'neutral'];
      const title = item ? item.label || 'Transaction' : '';
      const at = item?.at;
      const when = new Date(at);
      const stamp = Number.isFinite(at) && Number.isFinite(when.getTime()) ? when.toISOString() : '';
      const next = JSON.stringify([title, word, tone, stamp]);
      if (next === previous) return;
      previous = next;
      empty.hidden = !!item;
      button.hidden = !item;
      label.textContent = title;
      status.textContent = word;
      status.dataset.tone = tone;
      date.hidden = !stamp;
      date.dateTime = stamp;
      date.textContent = stamp ? (when.getFullYear() === new Date().getFullYear() ? shortDate() : fullDate()).format(when) : '';
      if (item) button.setAttribute('aria-label', ['Open recent activity', title, word, date.textContent].filter(Boolean).join(', '));
      else button.removeAttribute('aria-label');
    },
  };
}
