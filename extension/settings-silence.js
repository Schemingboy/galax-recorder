import { $, request } from './ui.js';
import { SILENCE_OPTIONS } from './silence.js';

const group = $('silence-options'),
  notice = $('silence-notice');
const inputs = [...group.querySelectorAll('input')].filter((input) =>
  SILENCE_OPTIONS.includes(Number(input.value)),
);
let saving = false;
function show(message) {
  notice.textContent = message;
  notice.hidden = !message;
}
async function load() {
  if (saving) return;
  try {
    const status = await request('status');
    const recording = !!(status.state.active || status.state.starting);
    for (const input of inputs) {
      input.checked = Number(input.value) === status.silenceStopMinutes;
      // 录音进行中不能改，与后台规则一致。
      input.disabled = recording;
    }
  } catch (error) {
    for (const input of inputs) input.disabled = true;
    show(error.message);
  }
}
group.addEventListener('change', async (event) => {
  const minutes = Number(event.target.value);
  saving = true;
  try {
    await request('silence-setting', { minutes });
    show('');
  } catch (error) {
    show(error.message);
  } finally {
    saving = false;
    await load();
  }
});
await load();
const timer = setInterval(load, 2000);
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
