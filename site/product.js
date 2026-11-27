/* Prepared illustration only. No requests, booking actions or customer data. */
(() => {
  const root = document.querySelector('[data-ss-product]');
  if (!root) return;
  const example = root.querySelector('.ss-example');
  const tabs = [...root.querySelectorAll('[data-ss-scenario]')];
  const pause = root.querySelector('[data-ss-pause]');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const examples = {
    hours: { question: 'Hej! Har ni öppet på lördag?', answer: 'Hej! Ja, på lördag har vi öppet 10–14. Du är varmt välkommen.', next: 'Hitta till salongen', source: 'Hemsidan / Öppettider' },
    price: { question: 'Vad kostar en klippning hos er?', answer: 'Hej! En klippning kostar från 650 kr. I prislistan hittar du alla behandlingar och priser.', next: 'Se hela prislistan', source: 'Hemsidan / Prislista' },
    booking: { question: 'Hur bokar jag en tid?', answer: 'Du hittar vår bokning på hemsidan. Där väljer du behandling och en tid som passar dig.', next: 'Till bokningssidan', source: 'Hemsidan / Vanliga frågor' }
  };
  let userPaused = false;
  let onScreen = false;
  let elapsed = 0;
  let previous = null;
  let frame = null;
  const duration = 10800;
  const stageAt = time => time < 1700 ? 'question' : time < 3000 ? 'typing' : time < 5600 ? 'answer' : 'complete';
  const setStage = stage => { if (example.dataset.ssStage !== stage) example.dataset.ssStage = stage; };
  const canRun = () => onScreen && !document.hidden && !userPaused && !reduced.matches;
  function tick(time) {
    if (!canRun()) { frame = null; previous = null; return; }
    if (previous !== null) elapsed = (elapsed + Math.min(time - previous, 100)) % duration;
    previous = time;
    setStage(stageAt(elapsed));
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    const running = canRun();
    root.dataset.ssRunning = String(running);
    if (!running && frame !== null) { cancelAnimationFrame(frame); frame = null; previous = null; }
    if (reduced.matches || userPaused) setStage('complete');
    if (running && frame === null) { previous = null; frame = requestAnimationFrame(tick); }
    pause.disabled = reduced.matches;
    pause.setAttribute('aria-pressed', String(userPaused || reduced.matches));
    pause.setAttribute('aria-label', reduced.matches ? 'Stillbild visas med reducerad rörelse' : userPaused ? 'Spela exempelanimationen' : 'Pausa exempelanimationen');
    root.querySelector('[data-ss-pause-label]').textContent = reduced.matches ? 'Stillbild' : userPaused ? 'Spela' : 'Pausa';
    root.querySelector('[data-ss-pause-icon]').textContent = reduced.matches ? '—' : userPaused ? '▷' : 'Ⅱ';
  }
  function select(tab) {
    const scenario = examples[tab.dataset.ssScenario];
    if (!scenario) return;
    tabs.forEach(item => { const selected = item === tab; item.setAttribute('aria-selected', String(selected)); item.tabIndex = selected ? 0 : -1; });
    example.setAttribute('aria-labelledby', tab.id);
    ['question', 'answer', 'next', 'source'].forEach(key => root.querySelector(`[data-ss-${key}]`).textContent = scenario[key]);
    elapsed = 0;
    previous = null;
    setStage(userPaused || reduced.matches ? 'complete' : 'question');
    sync();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', event => {
      let target = null;
      if (event.key === 'ArrowRight') target = tabs[(index + 1) % tabs.length];
      if (event.key === 'ArrowLeft') target = tabs[(index + tabs.length - 1) % tabs.length];
      if (event.key === 'Home') target = tabs[0];
      if (event.key === 'End') target = tabs[tabs.length - 1];
      if (target) { event.preventDefault(); target.focus(); select(target); }
    });
  });
  pause.addEventListener('click', () => { userPaused = !userPaused; if (!userPaused) elapsed = 0; sync(); });
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; sync(); }, { threshold: .2 }).observe(example);
  sync();
})();
