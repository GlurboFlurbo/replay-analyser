// Design picker. Loaded in <head> so the saved design is set before the page paints (no flash).
(function () {
  const root = document.documentElement;
  try { const saved = localStorage.getItem('theme'); if (saved) root.dataset.theme = saved; } catch (e) { /* storage blocked */ }

  document.addEventListener('DOMContentLoaded', () => {
    const picker = document.getElementById('theme-picker');
    if (!picker) return;
    picker.value = root.dataset.theme || 'frost';
    if (!picker.value) picker.value = 'frost'; // unknown saved value
    picker.addEventListener('change', () => {
      root.dataset.theme = picker.value;
      try { localStorage.setItem('theme', picker.value); } catch (e) { /* storage blocked */ }
    });
  });
})();
