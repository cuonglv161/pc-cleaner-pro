'use strict';

(function () {
  const html = document.documentElement;
  const langSelect = document.getElementById('lang');
  const dlDialog = document.getElementById('downloadDialog');
  const dlClose = document.getElementById('dlClose');
  const yearEl = document.getElementById('year');

  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  function setLanguage(lang) {
    const valid = lang === 'en' ? 'en' : 'vi';
    html.lang = valid;
    if (langSelect) langSelect.value = valid;

    // Update page title
    const titleEl = document.querySelector('title');
    if (titleEl) {
      const nextTitle = titleEl.getAttribute('data-' + valid);
      if (nextTitle) document.title = nextTitle;
    }

    // Swap bilingual screenshots cleanly
    document.querySelectorAll('img[data-src-vi][data-src-en]').forEach((img) => {
      const targetSrc = img.getAttribute('data-src-' + valid);
      if (targetSrc && img.getAttribute('src') !== targetSrc) {
        img.setAttribute('src', targetSrc);
      }
    });

    try { localStorage.setItem('pccleaner_site_lang', valid); } catch (_) {}
  }

  let savedLang = 'vi';
  try {
    const stored = localStorage.getItem('pccleaner_site_lang');
    if (stored === 'en' || stored === 'vi') savedLang = stored;
  } catch (_) {}
  setLanguage(savedLang);

  if (langSelect) {
    langSelect.addEventListener('change', () => setLanguage(langSelect.value));
  }

  // Open download picker modal for all [data-download] buttons
  document.querySelectorAll('[data-download]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (!dlDialog || typeof dlDialog.showModal !== 'function') return;
      e.preventDefault();
      dlDialog.showModal();
    });
  });

  if (dlClose && dlDialog) {
    dlClose.addEventListener('click', () => dlDialog.close());
    dlDialog.addEventListener('click', (e) => {
      if (e.target === dlDialog) dlDialog.close();
    });
  }

  // Lifetime / Yearly pricing toggle
  document.querySelectorAll('.toggle button[data-show]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-show');
      document.querySelectorAll('.toggle button[data-show]').forEach((b) => {
        b.classList.toggle('on', b === btn);
      });
      document.querySelectorAll('.plans[data-billing]').forEach((el) => {
        el.hidden = el.getAttribute('data-billing') !== target;
      });
    });
  });

  // Copy hotline button
  const copyPhoneBtn = document.getElementById('btnCopyPhone');
  if (copyPhoneBtn) {
    copyPhoneBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText('0942339229');
        const oldHtml = copyPhoneBtn.innerHTML;
        copyPhoneBtn.textContent = html.lang === 'en' ? 'Copied!' : 'Đã sao chép!';
        setTimeout(() => { copyPhoneBtn.innerHTML = oldHtml; }, 2000);
      } catch (_) {}
    });
  }
})();
