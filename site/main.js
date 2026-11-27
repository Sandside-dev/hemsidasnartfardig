// Sandside UF — interaktion
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* Nav: transparent bara över hero-fotot, annars solid */
  const nav = $('[data-nav]');
  const hero = $('.hero');
  const chat = $('[data-chat]');
  const onScroll = () => {
    const photoEnd = hero.offsetHeight - $('.hero__band').offsetHeight;
    nav.classList.toggle('is-solid', scrollY + 64 > photoEnd);
    // Chatt-pillen dyker upp när hero-knappen "Testa chattbotten" lämnat bild

  };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll);
  onScroll();

  /* Mobilmenyn är en disclosure med samma länkar som på desktop. */
  const navToggle = $('[data-nav-toggle]');
  const navMenu = $('[data-nav-menu]');
  const mobileNav = matchMedia('(max-width: 960px)');
  const setMenu = (open, returnFocus = false) => {
    nav.classList.toggle('is-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
    $('[data-nav-label]').textContent = open ? 'Stäng' : 'Meny';
    navMenu.inert = mobileNav.matches && !open;
    if (returnFocus) navToggle.focus();
  };
  navToggle.addEventListener('click', () => setMenu(!nav.classList.contains('is-open')));
  navMenu.addEventListener('click', (event) => {
    if (event.target.closest('a,button')) setMenu(false);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!nav.contains(event.target) && nav.classList.contains('is-open')) setMenu(false);
  });
  nav.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !nav.contains(event.relatedTarget)) setMenu(false);
  });
  addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('is-open')) setMenu(false, true);
  });
  mobileNav.addEventListener('change', () => setMenu(false));
  setMenu(false);

  /* Reveal, en riktning: uppåt. Syskon förskjuts 80ms. */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      const sibs = [...e.target.parentElement.children].filter((c) => c.classList.contains('reveal'));
      e.target.style.transitionDelay = `${Math.max(0, sibs.indexOf(e.target)) * 80}ms`;
      e.target.classList.add('is-in');
      io.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -10% 0px' });
  $$('.reveal').forEach((el) => io.observe(el));

  /* data-loop-end: loopa bara första tagningen i klipp med flera tagningar */
  $$('video[data-loop-end]').forEach((v) => {
    const end = parseFloat(v.dataset.loopEnd);
    v.removeAttribute('loop');
    v.addEventListener('timeupdate', () => { if (v.currentTime >= end) v.currentTime = 0; });
    v.addEventListener('ended', () => { v.currentTime = 0; v.play().catch(() => {}); });
  });

  /* Video: spela bara när den syns */
  $$('video').forEach((v) => {
    v.muted = true; v.defaultMuted = true; v.setAttribute('playsinline', '');
    const start = () => v.play().catch(() => {});
    ['pointerdown', 'touchstart', 'keydown', 'scroll'].forEach((ev) =>
      addEventListener(ev, () => { if (v.paused && v.dataset.visible === '1') start(); }, { passive: true }));
    v.addEventListener('loadeddata', () => { if (v.dataset.visible === '1') start(); });
    v.addEventListener('ended', () => { v.currentTime = 0; start(); });
    v.addEventListener('canplay', () => { if (v.paused && v.dataset.visible === '1') start(); });
    new IntersectionObserver(([e]) => { v.dataset.visible = e.isIntersecting ? '1' : '0'; e.isIntersecting ? start() : v.pause(); }).observe(v);
  });

})();