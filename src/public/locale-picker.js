'use strict';

(() => {
  const byId = id => document.getElementById(id);
  const dialog = byId('locale-picker');
  if (typeof dialog?.showModal !== 'function') return;

  const title = byId('locale-title');
  const search = byId('locale-search');
  const clear = byId('locale-clear');
  const status = byId('locale-status');
  const results = byId('locale-results');
  const languageError = byId('language-error');

  const normalize = value => value.toLocaleLowerCase('ru').normalize('NFD')
    .replace(/\p{Diacritic}/gu, '').trim();
  const countryOptions = Array.from(byId('country').options, option => ({
    value: option.value,
    label: option.text.replace(/ \([A-Z]{2}\)$/, ''),
    detail: option.value === 'auto' ? 'Автоматическое определение' : option.dataset.alias,
    mark: option.value === 'auto' ? 'АВТО' : option.value,
    keys: [option.value, option.text, option.dataset.alias, option.value === 'US' ? 'USA Америка' : ''],
  }));
  const languageOptions = Array.from(byId('langs').options, option => ({
    value: option.value,
    label: option.label,
    detail: option.value === option.label ? '' : option.value,
    mark: option.dataset.code?.split('-')[0].toUpperCase() || 'Аа',
    keys: [option.value, option.label, option.dataset.code, option.dataset.native, option.dataset.alias],
  })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));

  for (const entry of [...countryOptions, ...languageOptions]) {
    entry.aliases = entry.keys.filter(Boolean).map(normalize);
    entry.keys = entry.aliases.flatMap(key => [key, ...key.split(/[\s-]+/)]);
  }

  let field;
  let entries;
  let opener;

  function refreshButton(name, options) {
    const control = byId(name);
    const trigger = byId(name + '-trigger');
    const entry = options.find(option => option.value === control.value);
    const value = trigger.querySelector('.locale-value');
    value.textContent = entry?.label || control.value || 'Выбрать язык';
    value.classList.toggle('empty', !control.value);
    trigger.querySelector('.locale-mark').textContent = entry?.mark || 'Аа';
  }

  function choose(entry) {
    field.value = entry.value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    dialog.close();
  }

  function makeRow(entry) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'locale-option';
    li.append(button);

    const mark = document.createElement('span');
    mark.className = 'locale-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = entry.mark;
    const text = document.createElement('span');
    const label = document.createElement('strong');
    label.textContent = entry.label;
    text.append(label);
    if (entry.detail) {
      const detail = document.createElement('small');
      detail.textContent = entry.detail;
      text.append(detail);
    }
    button.append(mark, text);
    if (field.value === entry.value) {
      button.setAttribute('aria-current', 'true');
      const check = document.createElement('span');
      check.className = 'locale-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      button.append(check);
    }
    button.addEventListener('click', () => choose(entry));
    return li;
  }

  function render() {
    const raw = search.value.trim();
    const query = normalize(raw);
    const words = query.split(/\s+/);
    const matches = entries.filter(entry => words.every(word =>
      entry.keys.some(key => key.includes(word))));
    if (query) {
      const relevance = entry => entry.aliases.includes(query) ? 2 : Number(entry.keys.some(key => key.startsWith(query)));
      matches.sort((a, b) => relevance(b) - relevance(a));
    }
    const rows = matches.map(makeRow);
    const isLanguage = field.id === 'language';
    if (isLanguage && query && !matches.some(entry =>
      entry.aliases.includes(query))) {
      rows.push(makeRow({ value: raw, label: 'Выбрать «' + raw + '»', detail: 'Свой вариант языка', mark: 'Аа' }));
    }
    const message = matches.length
      ? (query ? 'Найдено: ' + matches.length : isLanguage ? 'Можно ввести свой вариант' : 'Выберите страну или автоопределение')
      : (isLanguage ? 'Нет совпадений в списке' : 'Страна не найдена. Проверьте название или код.');
    status.textContent = message;
    results.replaceChildren(...rows);
    results.scrollTop = 0;
    clear.hidden = !search.value;
  }

  for (const [name, options] of [['country', countryOptions], ['language', languageOptions]]) {
    const control = byId(name);
    const trigger = byId(name + '-trigger');
    control.hidden = true;
    trigger.hidden = false;
    byId(name + '-label').htmlFor = trigger.id;
    refreshButton(name, options);
    control.addEventListener('change', () => {
      refreshButton(name, options);
      if (name === 'language' && control.value) {
        trigger.removeAttribute('aria-invalid');
        trigger.setAttribute('aria-describedby', 'language-hint');
        languageError.textContent = '';
      }
    });
    trigger.addEventListener('click', () => {
      field = control;
      entries = options;
      opener = trigger;
      const isLanguage = name === 'language';
      title.textContent = isLanguage ? 'Язык перевода' : 'Страна (ГЕО)';
      search.placeholder = isLanguage ? 'Например, русский или Spanish…' : 'Например, Узбекистан или UZ…';
      search.setAttribute('aria-label', isLanguage ? 'Поиск языка' : 'Поиск страны');
      search.value = '';
      render();
      dialog.showModal();
      if (!matchMedia('(pointer: coarse)').matches) search.focus();
    });
  }

  byId('language').addEventListener('invalid', event => {
    event.preventDefault();
    const trigger = byId('language-trigger');
    languageError.textContent = 'Выберите язык перевода.';
    trigger.setAttribute('aria-invalid', 'true');
    trigger.setAttribute('aria-describedby', 'language-hint language-error');
    trigger.focus();
  });

  search.addEventListener('input', render);
  clear.addEventListener('click', () => {
    search.value = '';
    search.focus();
    render();
  });
  byId('locale-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!dialog.open) opener?.focus({ preventScroll: true });
  });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const buttons = Array.from(results.querySelectorAll('button'));
    const index = buttons.indexOf(event.target);
    if (event.target === search && event.key === 'Enter') {
      event.preventDefault();
      buttons[0]?.click();
    } else if ((event.target === search || index >= 0) && event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[index + 1]?.focus();
    } else if (index >= 0 && event.key === 'ArrowUp') {
      event.preventDefault();
      (buttons[index - 1] || search).focus();
    }
  });
})();
