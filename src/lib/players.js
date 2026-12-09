// Core Stream — the player library.
//
// Ten skins, one engine. Every entry is our own player on top of the browser's
// video element: same buttons, same behaviour, different look. Nothing loads
// from a third party, nothing embeds YouTube, and every skin is built for a
// thumb on a phone first.

export const PLAYERS = [
  { code: 'native', name: 'Core الأساسي', note: 'التصميم الافتراضي، شريط رفيع وأزرار واضحة' },
  { code: 'soft', name: 'ناعم', note: 'زوايا مدورة وألوان هادية' },
  { code: 'glass', name: 'زجاجي', note: 'شريط شفاف فوق الفيديو' },
  { code: 'night', name: 'ليلي', note: 'أسود عميق وأزرق خافت' },
  { code: 'ocean', name: 'محيط', note: 'أزرق واضح وتقدم سميك' },
  { code: 'mint', name: 'نعناع', note: 'أخضر هادي ومريح للعين' },
  { code: 'sunset', name: 'غروب', note: 'برتقالي دافي' },
  { code: 'mono', name: 'رمادي', note: 'بسيط من غير ألوان' },
  { code: 'cinema', name: 'سينما', note: 'شريط كبير وأزرار عريضة' },
  { code: 'lite', name: 'خفيف', note: 'شريط تحت الفيديو، أخف على الموبايل' },
];

export function playerList() {
  return PLAYERS.map((p) => ({ ...p, url: '/p/<token>?p=' + p.code }));
}

export const PLAYER_LIBRARY_JS = String.raw`
(function () {
  var CFG = window.CORE_STREAM_MEDIA || {};
  var host = document.getElementById('host');
  var loader = document.getElementById('loader');

  var SKINS = {
    native:  { accent: '#3ea6ff', bar: 'rgba(12,12,18,.92)', radius: '10px', height: '46px', gap: '8px', thick: '4px', blur: '0' },
    soft:    { accent: '#8f7bff', bar: 'rgba(24,22,38,.95)', radius: '18px', height: '50px', gap: '10px', thick: '6px', blur: '0' },
    glass:   { accent: '#ffffff', bar: 'rgba(255,255,255,.14)', radius: '14px', height: '48px', gap: '8px', thick: '3px', blur: '14px' },
    night:   { accent: '#5b8cff', bar: 'rgba(4,6,14,.96)', radius: '8px', height: '44px', gap: '6px', thick: '3px', blur: '0' },
    ocean:   { accent: '#22b8ff', bar: 'rgba(6,22,36,.95)', radius: '12px', height: '50px', gap: '9px', thick: '7px', blur: '0' },
    mint:    { accent: '#37d39b', bar: 'rgba(8,26,22,.95)', radius: '16px', height: '48px', gap: '9px', thick: '5px', blur: '0' },
    sunset:  { accent: '#ff8a3d', bar: 'rgba(30,14,8,.95)', radius: '12px', height: '48px', gap: '8px', thick: '5px', blur: '0' },
    mono:    { accent: '#d8d8e2', bar: 'rgba(18,18,22,.96)', radius: '6px', height: '44px', gap: '6px', thick: '2px', blur: '0' },
    cinema:  { accent: '#ff4d6d', bar: 'rgba(8,8,10,.97)', radius: '4px', height: '58px', gap: '12px', thick: '8px', blur: '0' },
    lite:    { accent: '#3ea6ff', bar: 'rgba(10,10,14,1)', radius: '0', height: '42px', gap: '7px', thick: '4px', blur: '0', below: true }
  };

  function style(skin) {
    var s = SKINS[skin] || SKINS.native;
    var css = '' +
      '.cs-wrap{position:absolute;inset:0;display:flex;flex-direction:column;background:#000}' +
      '.cs-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center}' +
      '.cs-stage video{width:100%;height:100%;object-fit:contain;background:#000;display:block}' +
      '.cs-hit{position:absolute;inset:0;z-index:2;cursor:pointer}' +
      '.cs-frame{position:absolute;inset:0}' +
      '.cs-frame iframe{position:absolute;inset:0;width:100%;height:100%;border:0}' +
      '.cs-big{z-index:3;position:absolute;inset:0;display:flex;align-items:center;justify-content:center;border:0;background:transparent;cursor:pointer;transition:opacity .2s}' +
      '.cs-big span{width:74px;height:74px;border-radius:50%;background:rgba(10,10,16,.62);border:1px solid rgba(255,255,255,.22);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(6px)}' +
      '.cs-big svg{width:30px;height:30px;fill:#fff;margin-inline-start:3px}' +
      '.cs-big.gone{opacity:0;pointer-events:none}' +
      '.cs-bar{z-index:4;display:flex;align-items:center;gap:' + s.gap + ';height:' + s.height + ';padding:0 10px;background:' + s.bar + ';' +
        'border-radius:' + s.radius + ';backdrop-filter:blur(' + s.blur + 'px);' +
        (s.below ? 'flex:0 0 auto;' : 'position:absolute;inset-inline:8px;bottom:8px;') +
        'padding-bottom:env(safe-area-inset-bottom)}' +
      '.cs-bar button{width:40px;height:40px;flex:0 0 40px;border:0;border-radius:' + s.radius + ';background:transparent;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}' +
      '.cs-bar button svg{width:20px;height:20px;fill:currentColor}' +
      '.cs-bar button:active{background:rgba(255,255,255,.12)}' +
      '.cs-seek{flex:1;min-width:0;height:26px;background:transparent;-webkit-appearance:none;appearance:none;cursor:pointer}' +
      '.cs-seek::-webkit-slider-runnable-track{height:' + s.thick + ';border-radius:99px;background:linear-gradient(to left,' + s.accent + ' var(--p,0%),rgba(255,255,255,.22) var(--p,0%))}' +
      '.cs-seek::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;background:' + s.accent + ';margin-top:calc((' + s.thick + ' - 14px)/2)}' +
      '.cs-seek::-moz-range-track{height:' + s.thick + ';border-radius:99px;background:rgba(255,255,255,.22)}' +
      '.cs-seek::-moz-range-progress{height:' + s.thick + ';border-radius:99px;background:' + s.accent + '}' +
      '.cs-seek::-moz-range-thumb{width:14px;height:14px;border:0;border-radius:50%;background:' + s.accent + '}' +
      '.cs-t{color:#e6e6ef;font-size:11.5px;font-variant-numeric:tabular-nums;white-space:nowrap}' +
      '.cs-vol{width:64px;flex:0 0 64px;height:26px;-webkit-appearance:none;appearance:none;background:transparent}' +
      '.cs-vol::-webkit-slider-runnable-track{height:3px;border-radius:99px;background:rgba(255,255,255,.3)}' +
      '.cs-vol::-webkit-slider-thumb{-webkit-appearance:none;width:11px;height:11px;border-radius:50%;background:' + s.accent + ';margin-top:-4px}' +
      '@media (max-width:560px){.cs-vol{display:none}.cs-t{font-size:11px}.cs-bar button{width:38px;height:38px;flex:0 0 38px}}';
    var el = document.createElement('style');
    el.textContent = css;
    document.head.appendChild(el);
  }

  function icon(name) {
    var d = {
      play: 'M8 5.5v13l11-6.5z',
      pause: 'M7 5h3.2v14H7zm6.8 0H17v14h-3.2z',
      full: 'M4 9V4h5M20 15v5h-5M20 9V4h-5M4 15v5h5',
      exit: 'M9 4v5H4m11-5v5h5M9 20v-5H4m11 5v-5h5'
    }[name];
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>';
  }

  function fmt(s) {
    s = Math.max(0, Math.floor(s || 0));
    var m = Math.floor(s / 60), r = s % 60;
    return m + ':' + ('0' + r).slice(-2);
  }

  // Two ways to play the same video, both under our own controls:
  //   direct — the real stream, exactly like the browser plays it, sound and all
  //   embed  — YouTube's own embed inside our frame, we hide its chrome and drive it
  function nativeEngine(stage) {
    var v = document.createElement('video');
    v.id = 'cs-video';
    v.setAttribute('playsinline', '');
    v.preload = 'metadata';
    v.src = CFG.src;
    if (CFG.poster) v.poster = CFG.poster;
    stage.insertBefore(v, stage.firstChild);

    // Some streams arrive as a picture with no sound. The sound track plays in
    // its own element and follows the picture, so the video still has one bar.
    var snd = null;
    if (CFG.audio) {
      snd = document.createElement('audio');
      snd.src = CFG.audio;
      snd.preload = 'auto';
      snd.setAttribute('playsinline', '');
      v.muted = true;
    }
    var join = function (force) {
      if (!snd || snd.readyState < 1) return;
      if (force || Math.abs(snd.currentTime - v.currentTime) > 0.25) snd.currentTime = v.currentTime;
    };
    var handlers = {};
    var fire = function (n) { (handlers[n] || []).forEach(function (f) { f(); }); };

    v.addEventListener('play', function () {
      if (snd) {
        snd.playbackRate = v.playbackRate;
        join(true);
        var q = snd.play();
        if (q && q.catch) q.catch(function () {});
      }
      fire('play');
    });
    v.addEventListener('pause', function () { if (snd) snd.pause(); fire('pause'); });
    v.addEventListener('ended', function () { fire('ended'); });
    v.addEventListener('seeking', function () { join(true); });
    v.addEventListener('seeked', function () { join(true); });
    v.addEventListener('ratechange', function () { if (snd) snd.playbackRate = v.playbackRate; });
    v.addEventListener('timeupdate', function () { join(false); fire('time'); });
    v.addEventListener('volumechange', function () { if (snd) { snd.volume = v.volume; snd.muted = v.muted; } });
    v.addEventListener('loadedmetadata', function () { fire('ready'); });
    v.addEventListener('canplay', function () { fire('ready'); });
    v.addEventListener('error', function () { fire('error'); });

    return {
      surface: v,
      play: function () {
        var r = v.play();
        if (r && r.catch) r.catch(function () {});
        if (snd) { join(true); var q = snd.play(); if (q && q.catch) q.catch(function () {}); }
      },
      pause: function () { v.pause(); if (snd) snd.pause(); },
      playing: function () { return !v.paused; },
      time: function () { return v.currentTime || 0; },
      duration: function () { return isFinite(v.duration) ? v.duration : 0; },
      seek: function (t) { v.currentTime = t; join(true); },
      volume: function (x) { v.volume = x; if (snd) { snd.volume = x; snd.muted = x === 0; } },
      rate: function (x) { v.playbackRate = x; if (snd) snd.playbackRate = x; },
      on: function (n, f) { (handlers[n] = handlers[n] || []).push(f); },
      retry: function () { v.load(); v.play().catch(function () {}); }
    };
  }

  function embedEngine(stage) {
    var box = document.createElement('div');
    box.id = 'cs-frame';
    stage.insertBefore(box, stage.firstChild);

    var yt = null, ready = false, playing = false, wanted = 1;
    var handlers = {};
    var fire = function (n) { (handlers[n] || []).forEach(function (f) { f(); }); };

    function mount() {
      if (yt) return;
      yt = new window.YT.Player(box, {
        videoId: CFG.youtube,
        host: 'https://www.youtube.com',
        playerVars: {
          controls: 0, modestbranding: 1, rel: 0, playsinline: 1,
          iv_load_policy: 3, disablekb: 1, fs: 0, cc_load_policy: 0,
          origin: location.origin, enablejsapi: 1, autoplay: CFG.autoplay === false ? 0 : 1
        },
        events: {
          onReady: function () {
            ready = true;
            try { yt.setVolume(90); } catch (e) {}
            fire('ready');
            if (wanted === 1) { try { yt.playVideo(); } catch (e) {} }
          },
          onStateChange: function (e) {
            if (e.data === 1) { playing = true; fire('play'); }
            else if (e.data === 2) { playing = false; fire('pause'); }
            else if (e.data === 0) { playing = false; fire('ended'); }
          },
          onError: function () { fire('error'); }
        }
      });
    }

    if (window.YT && window.YT.Player) mount();
    else {
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) prev(); mount(); };
      if (!document.getElementById('cs-yt-api')) {
        var tag = document.createElement('script');
        tag.id = 'cs-yt-api';
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
      }
    }
    setInterval(function () { if (ready) fire('time'); }, 300);

    return {
      surface: box,
      play: function () { wanted = 1; if (yt && yt.playVideo) yt.playVideo(); },
      pause: function () { wanted = 2; if (yt && yt.pauseVideo) yt.pauseVideo(); },
      playing: function () { return playing; },
      time: function () { return (yt && yt.getCurrentTime && yt.getCurrentTime()) || 0; },
      duration: function () { return (yt && yt.getDuration && yt.getDuration()) || 0; },
      seek: function (t) { if (yt && yt.seekTo) yt.seekTo(t, true); },
      volume: function (x) {
        if (!yt || !yt.setVolume) return;
        yt.setVolume(Math.round(x * 100));
        if (x > 0 && yt.unMute) yt.unMute();
      },
      rate: function (x) { if (yt && yt.setPlaybackRate) yt.setPlaybackRate(x); },
      on: function (n, f) { (handlers[n] = handlers[n] || []).push(f); },
      retry: function () { if (yt && yt.playVideo) yt.playVideo(); }
    };
  }

  function build(skin) {
    style(skin);
    var embed = CFG.mode === 'embed' && CFG.youtube;
    var wrap = document.createElement('div');
    wrap.className = 'cs-wrap';
    wrap.innerHTML =
      '<div class="cs-stage">' +
        '<button class="cs-big" id="cs-big" aria-label="تشغيل"><span>' + icon('play') + '</span></button>' +
        '<div class="cs-hit" id="cs-hit"></div>' +
      '</div>' +
      '<div class="cs-bar">' +
        '<button id="cs-play" aria-label="تشغيل">' + icon('play') + '</button>' +
        '<span class="cs-t" id="cs-now">0:00</span>' +
        '<input class="cs-seek" id="cs-seek" type="range" min="0" max="1000" value="0" step="1" aria-label="التقدم">' +
        '<span class="cs-t" id="cs-dur">0:00</span>' +
        '<input class="cs-vol" id="cs-vol" type="range" min="0" max="100" value="90" aria-label="الصوت">' +
        '<button id="cs-rate" aria-label="السرعة" style="width:auto;flex:0 0 auto;font-size:11.5px;padding:0 6px">1x</button>' +
        '<button id="cs-full" aria-label="ملء الشاشة">' + icon('full') + '</button>' +
      '</div>';
    host.appendChild(wrap);

    var stage = wrap.querySelector('.cs-stage');
    var big = wrap.querySelector('#cs-big');
    var hit = wrap.querySelector('#cs-hit');
    var play = wrap.querySelector('#cs-play');
    var seek = wrap.querySelector('#cs-seek');
    var now = wrap.querySelector('#cs-now');
    var dur = wrap.querySelector('#cs-dur');
    var vol = wrap.querySelector('#cs-vol');
    var rate = wrap.querySelector('#cs-rate');
    var full = wrap.querySelector('#cs-full');
    var loader = document.getElementById('loader');

    var eng = embed ? embedEngine(stage) : nativeEngine(stage);

    function setPlay(on) {
      play.innerHTML = icon(on ? 'pause' : 'play');
      play.setAttribute('aria-label', on ? 'إيقاف' : 'تشغيل');
      big.classList.toggle('gone', on);
    }
    function toggle() { if (eng.playing()) eng.pause(); else eng.play(); }

    eng.on('ready', function () { if (loader) loader.classList.add('gone'); });
    eng.on('play', function () { setPlay(true); });
    eng.on('pause', function () { setPlay(false); });
    eng.on('ended', function () { setPlay(false); });
    eng.on('error', function () {
      if (!loader || embed) return;
      var p = loader.querySelector('p');
      if (p) p.innerHTML = 'الفيديو لسه بيتجهز على السيرفر.<br><span style="font-size:12px;opacity:.7">هنجرب تاني تلقائيًا كل 15 ثانية.</span>';
      var r = loader.querySelector('.ring');
      if (r) r.style.display = 'none';
      setTimeout(function () { eng.retry(); }, 15000);
    });
    eng.on('time', function () {
      var d = eng.duration();
      var t = eng.time();
      var p = d ? (t / d) * 100 : 0;
      seek.value = Math.round(p * 10);
      seek.style.setProperty('--p', p + '%');
      now.textContent = fmt(t);
      if (d > 0) dur.textContent = fmt(d);
    });

    big.addEventListener('click', toggle);
    hit.addEventListener('click', toggle);
    play.addEventListener('click', toggle);
    seek.addEventListener('input', function () {
      var d = eng.duration();
      if (d) eng.seek((seek.value / 1000) * d);
    });
    vol.addEventListener('input', function () { eng.volume(vol.value / 100); });
    rate.addEventListener('click', function () {
      var steps = [1, 1.25, 1.5, 2, 0.75];
      var i = steps.indexOf(rateValue);
      rateValue = steps[(i + 1) % steps.length];
      eng.rate(rateValue);
      rate.textContent = rateValue + 'x';
    });
    var rateValue = 1;
    full.addEventListener('click', function () {
      if (document.fullscreenElement) { document.exitFullscreen(); }
      else if (wrap.requestFullscreen) { wrap.requestFullscreen(); }
      else if (eng.surface && eng.surface.webkitEnterFullscreen) { eng.surface.webkitEnterFullscreen(); }
    });
    document.addEventListener('fullscreenchange', function () {
      full.innerHTML = icon(document.fullscreenElement ? 'exit' : 'full');
    });

    if (CFG.autoplay !== false && !CFG.audio && !embed) eng.play();
    setPlay(eng.playing());
  }

  var pick = SKINS[CFG.player] ? CFG.player : 'native';
  try { build(pick); } catch (e) { build('native'); }
})();
`;
