const video = document.getElementById('traffic-video');
const scrub = document.getElementById('scrub');
const timecode = document.getElementById('timecode');
const addCrashButton = document.getElementById('add-crash');
const exportButton = document.getElementById('export-crashes');
const autoDetectButton = document.getElementById('auto-detect');
const statusLabel = document.getElementById('auto-status');
const alertOverlay = document.getElementById('video-alert');
const eventsList = document.getElementById('events-list');
const emptyState = document.getElementById('events-empty');

const API_BASE = window.ACCIDENT_API_BASE || 'http://127.0.0.1:8000';

let events = [];
let idCounter = 1;
let alertWindows = [];

const formatTimestamp = (seconds) => {
  const date = new Date(seconds * 1000);
  return date.toISOString().substring(14, 23);
};

const updateTimecode = () => {
  timecode.textContent = formatTimestamp(video.currentTime || 0);
};

const setStatus = (message, tone = 'info') => {
  if (!statusLabel) return;
  statusLabel.textContent = message;
  statusLabel.dataset.tone = tone;
};

const updateAlertOverlay = () => {
  if (!alertOverlay) return;
  const active = alertWindows.some(
    ({ start, end }) => video.currentTime >= start && video.currentTime <= end,
  );
  alertOverlay.hidden = !active;
};

const renderEvents = () => {
  eventsList.innerHTML = '';
  if (events.length === 0) {
    emptyState.style.display = 'block';
    return;
  }

  emptyState.style.display = 'none';
  events
    .slice()
    .sort((a, b) => a.time - b.time)
    .forEach((event) => {
      const item = document.createElement('li');

      const timestampButton = document.createElement('button');
      timestampButton.type = 'button';
      timestampButton.className = 'event__timestamp';
      timestampButton.textContent = formatTimestamp(event.time);
      timestampButton.addEventListener('click', () => {
        video.currentTime = event.time;
        video.pause();
      });

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'event__notes';
      noteInput.placeholder = 'Add note…';
      noteInput.value = event.note;
      noteInput.addEventListener('input', (e) => {
        event.note = e.target.value;
      });

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'event__remove';
      removeButton.textContent = 'Remove';
      removeButton.addEventListener('click', () => {
        events = events.filter((entry) => entry.id !== event.id);
        alertWindows = alertWindows.filter((entry) => entry.id !== event.id);
        renderEvents();
        updateAlertOverlay();
      });

      item.append(timestampButton, noteInput, removeButton);
      eventsList.appendChild(item);
    });
};

const syncScrub = () => {
  if (video.readyState >= 1 && !Number.isNaN(video.duration)) {
    scrub.max = video.duration;
    scrub.disabled = false;
    updateTimecode();
  } else {
    scrub.disabled = true;
  }
};

const addCrashEvent = () => {
  if (!video.duration) return;
  const currentTime = video.currentTime;
  events.push({
    id: idCounter,
    time: currentTime,
    note: '',
  });
  alertWindows.push({
    id: idCounter,
    start: Math.max(0, currentTime - 0.5),
    end: currentTime + 0.5,
  });
  idCounter += 1;
  renderEvents();
  updateAlertOverlay();
};

const exportEvents = () => {
  if (events.length === 0) {
    alert('No crash events to export yet.');
    return;
  }

  const payload = events
    .slice()
    .sort((a, b) => a.time - b.time)
    .map((event) => ({
      timestamp_seconds: Number(event.time.toFixed(3)),
      timestamp_label: formatTimestamp(event.time),
      note: event.note,
    }));

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'crash-events.json';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
};

const adoptAutoEvents = (autoEvents, windows) => {
  events = autoEvents;
  alertWindows = windows;
  const currentMax = events.reduce((max, event) => Math.max(max, event.id), 0);
  idCounter = currentMax + 1;
  renderEvents();
  updateAlertOverlay();
};

const loadAutoEvents = async (refresh = false) => {
  if (!autoDetectButton) return;
  try {
    setStatus(refresh ? 'Running auto detection…' : 'Loading auto detection results…');
    const url = new URL('/accident/events', API_BASE);
    if (refresh) url.searchParams.set('refresh', 'true');

    const response = await fetch(url.toString(), { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload = await response.json();
    const items = Array.isArray(payload.events) ? payload.events : [];
    const transformed = items
      .map((event, index) => {
        const timestamp =
          typeof event.timestamp_seconds === 'number'
            ? event.timestamp_seconds
            : typeof event.timestamp === 'number'
            ? event.timestamp
            : 0;
        const score = typeof event.score === 'number' ? event.score : null;
        return {
          id: idCounter + index,
          time: timestamp,
          note: score !== null ? `Auto-detected (score ${score})` : 'Auto-detected',
        };
      })
      .sort((a, b) => a.time - b.time);

    const windows = items.map((event, index) => {
      const start =
        typeof event.window_start === 'number' ? event.window_start : event.timestamp_seconds ?? 0;
      const end =
        typeof event.window_end === 'number' ? event.window_end : (event.timestamp_seconds ?? 0) + 1;
      return { id: idCounter + index, start, end };
    });

    adoptAutoEvents(transformed, windows);

    const generated =
      typeof payload.generated_at === 'number'
        ? new Date(payload.generated_at * 1000).toLocaleTimeString()
        : 'recently';
    setStatus(`${transformed.length} crashes detected (${generated}).`, 'success');
  } catch (error) {
    console.error('[auto-detect] failed', error);
    setStatus(`Auto detection failed: ${error.message}`, 'error');
  }
};

syncScrub();

video.addEventListener('loadedmetadata', syncScrub);

video.addEventListener('timeupdate', () => {
  if (!scrub.matches(':active')) {
    scrub.value = video.currentTime;
  }
  updateTimecode();
  updateAlertOverlay();
});

scrub.addEventListener('input', (event) => {
  video.currentTime = Number(event.target.value);
  updateTimecode();
  updateAlertOverlay();
});

addCrashButton.addEventListener('click', addCrashEvent);
exportButton.addEventListener('click', exportEvents);

if (autoDetectButton) {
  autoDetectButton.addEventListener('click', () => loadAutoEvents(true));
}

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    addCrashEvent();
  }
});

renderEvents();

loadAutoEvents(false).then(() => {
  if (events.length === 0) {
    const presetEvent = {
      id: idCounter,
      time: 13,
      note: 'Preset (13s)',
    };
    events.push(presetEvent);
    alertWindows.push({
      id: idCounter,
      start: 12.5,
      end: 13.5,
    });
    idCounter += 1;
    renderEvents();
    updateAlertOverlay();
    setStatus('Preset crash highlighted at 00:13.', 'success');
  }
});

