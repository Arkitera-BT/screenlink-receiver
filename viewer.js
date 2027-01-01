// The TV side: shows one photo or video and follows the phone's pan and zoom.
// Positions are in units of the TV's size (see onTV in Sources/Viewer/ViewState.swift).
(function () {
  'use strict';
  var NAMESPACE = 'urn:x-cast:screenlink.viewer';
  var stage = document.getElementById('stage');
  var connecting = document.getElementById('connecting');

  // Until the phone sends its own text, in the TV's language.
  var LANGUAGE = (navigator.language || 'en').slice(0, 2).toLowerCase();
  var CONNECTING = { de: 'Verbinden …', fr: 'Connexion…', es: 'Conectando…', zh: '正在连接…', tr: 'Bağlanıyor…' }[LANGUAGE] || 'Connecting…';
  window.screenlinkConnecting = CONNECTING;
  connecting.firstChild.textContent = CONNECTING;

  // A short message in the middle of an empty screen, or at the bottom over a picture.
  var hush = null;
  function say(text, isOver) {
    clearTimeout(hush);
    connecting.firstChild.textContent = text;
    connecting.className = isOver ? 'over' : '';
    connecting.hidden = false;
  }
  // Goes away once the new picture is there, but stays long enough to read.
  function hushSoon(changesSize) {
    var video = document.querySelector('body > video'), start = Date.now();
    function away() { clearTimeout(hush); hush = setTimeout(function () { connecting.hidden = true; }, Math.max(0, 1200 - (Date.now() - start))); }
    if (!changesSize || !video) return away();
    hush = setTimeout(function () { connecting.hidden = true; }, 4000);
    video.addEventListener('resize', away, { once: true });
  }
  window.screenlinkSay = say;

  var current = null;      // { element, width, height }
  var target = { scale: 1, x: 0, y: 0, rotation: 0 };
  var shown = { scale: 1, x: 0, y: 0, rotation: 0 };
  var animating = false;
  var waiting = {};        // pictures loaded ahead of time, by address
  var report = function () {};

  function draw() {
    if (!current) return;
    var W = window.innerWidth, H = window.innerHeight;
    var sideways = shown.rotation % 180 !== 0;
    var fit = Math.min(W / (sideways ? current.height : current.width),
                       H / (sideways ? current.width : current.height));
    var w = current.width * fit, h = current.height * fit;
    var style = current.element.style;
    style.width = w + 'px';
    style.height = h + 'px';
    style.marginLeft = -w / 2 + 'px';
    style.marginTop = -h / 2 + 'px';
    style.transform = 'translate(' + shown.x * W + 'px,' + shown.y * H + 'px) rotate(' +
                      shown.rotation + 'deg) scale(' + shown.scale + ')';
  }

  // Ease towards the newest position so 30 updates a second look smooth.
  function step() {
    var moving = false;
    ['scale', 'x', 'y'].forEach(function (key) {
      var gap = target[key] - shown[key];
      if (Math.abs(gap) < 0.0005) { shown[key] = target[key]; }
      else { shown[key] += gap * 0.35; moving = true; }
    });
    draw();
    animating = moving;
    if (moving) requestAnimationFrame(step);
  }

  function show(message) {
    var ready = waiting[message.url];
    var element = ready || new Image();
    delete waiting[message.url];
    // Plain src attributes on purpose, so any picture works, wherever it comes from.
    if (!ready) element.src = message.url;
    present(element, message);
  }

  // Puts a photo or video on the screen, once there's something to see.
  function present(element, message) {
    var isVideo = !!element.pause;
    var previous = current && current.element;
    if (previous && previous.pause) previous.pause();
    if (film && film.element !== element) { if (film.load) film.load.abort(); film = null; }
    current = { element: element, width: message.width, height: message.height, id: message.id };
    target = { scale: 1, x: 0, y: 0, rotation: 0 };
    shown = { scale: 1, x: 0, y: 0, rotation: 0 };
    draw();
    function appear() {
      if (current.element !== element) { element.remove(); return; }
      element.className = 'on';
      report({ type: 'shown', id: message.id });
      Array.prototype.slice.call(stage.children).forEach(function (child) {
        if (child !== element) {
          child.className = '';
          setTimeout(function () { if (current.element === child) return; if (child.pause) { child.removeAttribute('src'); child.load(); } child.remove(); }, 300);
        }
      });
    }
    stage.appendChild(element);
    if (!isVideo) { element.decode().catch(function () {}).then(appear); return; }
    element.autoplay = !message.paused;
    element.addEventListener('loadeddata', appear, { once: true });
    ['playing', 'pause', 'ended', 'error', 'seeked'].forEach(function (name) {
      element.addEventListener(name, function () {
        if (current.element === element) report({ type: name === 'seeked' ? 'time' : name, id: message.id, time: element.currentTime, moving: false,
          code: element.error ? element.error.code + ' ' + element.error.message : 0 });
      });
    });
  }

  // The phone may play the same video, and follows this. TVs say "playing" up to 3 s before the picture moves.
  var lastTime = 0;
  setInterval(function () {
    var element = current && current.element;
    if (!element || !element.pause) return;
    check();
    if (element.readyState < 1) return;
    var time = element.currentTime;
    report({ type: 'time', id: current.id, time: time, moving: !element.paused && time !== lastTime });
    lastTime = time;
  }, 500);

  // Loads the next pictures quietly, so swiping shows them at once.
  function preload(urls) {
    var old = waiting;
    waiting = {};
    urls.forEach(function (url) {
      waiting[url] = old[url] || new Image();
      if (old[url]) return;
      waiting[url].src = url;
      waiting[url].decode().catch(function () {});      // decoding is the slow part on a TV
    });
  }

  // Swaps in a more detailed copy of the same photo once it's ready, without a flicker.
  function sharpen(message) {
    if (!current || message.id !== current.id) return;
    var old = current.element, element = new Image();
    element.src = message.url;
    element.decode().then(function () {
      if (!current || current.element !== old) return;
      element.className = 'on';
      element.style.transition = 'none';
      current.element = element;
      draw();
      stage.appendChild(element);
      setTimeout(function () { old.remove(); }, 100);
      report({ type: 'sharp', id: message.id });
    }).catch(function () {});
  }

  // One video keeps running, and the phone sends the parts that are needed: more of it, another place, or the same
  // place zoomed. A new video for each of those would interrupt and flash. The phone converts while this plays.
  // Times are in seconds of the whole video.
  var AHEAD = 20, BEHIND = 15;
  var film = null;         // { id, element, source, buffer, duration, load, asked }

  function feed(message) {
    if (!film || film.id !== message.id) openFilm(message);
    var mine = film, before = mine.work;
    if (mine.load) mine.load.abort();
    var load = mine.load = new AbortController();
    mine.n = message.n;                     // tells the phone which part an answer is about
    mine.asked = null;
    mine.isDone = false;
    mine.start = mine.end = message.at;     // what this load brings
    var isStill = false, kept = null;
    mine.work = mine.opened.then(function () { return before; }).then(function () { return quiet(mine); }).then(function () {
      if (load.signal.aborted) return;
      if (mine.source.readyState === 'ended') mine.buffer.remove(0, 0.001);      // opens it again
      return quiet(mine);
    }).then(function () {
      if (load.signal.aborted) return;
      mine.buffer.abort();                                // forget half a piece
      mine.buffer.timestampOffset = message.from;
      if (!message.replace) return;
      // What's still there looks different. Keep just enough to go on until the new part arrives.
      isStill = mine.element.paused;
      if (isStill) return cut(mine, 0, Infinity);
      return cut(mine, 0, mine.element.currentTime - 1).then(function () {
        kept = Math.max(message.at, mine.element.currentTime) + 1.5;
        return cut(mine, kept, Infinity);
      });
    }).then(function () { if (!load.signal.aborted) return fetch(message.url, { signal: load.signal }); }).then(function (reply) {
      if (!reply) return;
      if (!reply.ok) throw new Error('status ' + reply.status);
      var reader = reply.body.getReader();
      return reader.read().then(function next(part) {
        if (load.signal.aborted) return;
        if (part.done) { mine.isDone = true; return; }
        return room(mine, load).then(function () { return append(mine, part.value, load); }).then(function () {
          mine.end = Math.max(mine.end, until(mine, mine.end));
          // A paused picture is only drawn again after a jump, even one to the same place.
          if (isStill && until(mine, mine.element.currentTime)) { isStill = false; mine.element.currentTime = mine.element.currentTime; }
          if (kept !== null) { renew(mine, load, message.from, kept); kept = null; }
          return reader.read();
        }).then(next);
      });
    }).catch(function (error) {
      if (!load.signal.aborted && film === mine) report({ type: 'error', id: mine.id, n: message.n, code: String(error) });
    });
  }

  // Some TVs take many seconds of video in advance (8 on a Samsung monitor) and would show the old look until then.
  // A jump to the same moment makes them start over with the new part, once that's there.
  function renew(mine, load, from, kept) {
    var now = mine.element.currentTime, end = until(mine, now);
    if (load.signal.aborted || film !== mine) return;
    if (now < from + 0.05 || end < Math.min(kept + 0.1, mine.duration - 0.5)) { setTimeout(function () { renew(mine, load, from, kept); }, 50); return; }
    mine.element.currentTime = now;
  }

  function openFilm(message) {
    var element = document.createElement('video'), source = new MediaSource(), mine;
    mine = film = { id: message.id, element: element, source: source, duration: message.duration, work: Promise.resolve() };
    mine.opened = new Promise(function (done) {
      source.addEventListener('sourceopen', function () {
        if (mine.buffer) return;
        mine.buffer = source.addSourceBuffer(message.codecs);
        source.duration = message.duration;
        done();
      });
    });
    element.src = URL.createObjectURL(source);
    if (message.at) element.currentTime = message.at;
    present(element, message);
  }

  function quiet(mine) {
    return new Promise(function (done) {
      if (!mine.buffer.updating) done(); else mine.buffer.addEventListener('updateend', done, { once: true });
    });
  }
  function cut(mine, from, to) {
    return quiet(mine).then(function () {
      if (to <= from || from >= mine.source.duration || mine.source.readyState === 'closed') return;
      mine.buffer.remove(from, Math.min(to, mine.source.duration));
      return quiet(mine);
    });
  }
  function append(mine, data, load) {
    return quiet(mine).then(function () {
      if (load.signal.aborted) return;
      try { mine.buffer.appendBuffer(data); } catch (error) {
        if (error.name !== 'QuotaExceededError') throw error;
        return cut(mine, 0, mine.element.currentTime - 5).then(function () { return pause(500, load); }).then(function () { return append(mine, data, load); });
      }
      return quiet(mine);
    });
  }
  function pause(time, load) {
    return new Promise(function (done) { setTimeout(done, time); load.signal.addEventListener('abort', done, { once: true }); });
  }

  // How far the video could play on from a moment, or 0 if that moment isn't here.
  function until(mine, time) {
    var parts = mine.buffer ? mine.buffer.buffered : [];
    for (var i = 0; i < parts.length; i++) if (parts.start(i) <= time + 0.15 && parts.end(i) > time + 0.05) return parts.end(i);
    return 0;
  }
  // TVs have little memory, so load only a bit ahead, and drop what was seen a while ago.
  function room(mine, load) {
    var now = mine.element.currentTime;
    if (load.signal.aborted) return Promise.resolve();
    if (until(mine, now) < now + AHEAD) {
      var parts = mine.buffer.buffered;
      return parts.length && parts.start(0) < now - BEHIND - 5 ? cut(mine, 0, now - BEHIND) : Promise.resolve();
    }
    return pause(300, load).then(function () { return room(mine, load); });
  }
  function finish(mine) {
    if (!mine.isDone) return;           // it can't end in the middle of a piece
    quiet(mine).then(function () {
      if (mine.isDone && until(mine, mine.element.currentTime) > mine.duration - 0.5 && mine.source.readyState === 'open') mine.source.endOfStream();
    });
  }

  function seek(time) {
    if (!film) return;
    film.element.currentTime = Math.min(time, Math.max(0, film.duration - 0.2));
    check();
  }
  // Asks the phone for more when the next part isn't on its way.
  function check() {
    if (!film || !film.buffer || !current || current.element !== film.element) return;
    var now = film.element.currentTime, end = until(film, now);
    if (end > film.duration - 0.5) return finish(film);
    if (film.element.ended || now > film.duration - 0.1) return;
    var need = !end ? now : film.isDone && end < now + 8 ? end : null;
    if (need === null) { film.asked = null; return; }
    // The part that's loading now will contain it in a moment.
    if (!film.isDone && need > film.start - 0.3 && need < film.end + 3) return;
    // Ask again when it gets urgent, or when no answer came.
    var last = film.asked, moment = performance.now();
    if (last && Math.abs(last.time - need) < 0.5 && last.now === !end && moment - last.at < 3000) return;
    film.asked = { time: need, now: !end, at: moment };
    report({ type: 'need', id: film.id, n: film.n, time: need, now: !end });
  }

  var isGallery = false;   // not mirroring, which comes back by itself after a lost connection
  function handle(message) {
    var element = current && current.element;
    switch (message.type) {
      case 'ready': isGallery = true; say(message.text || 'Connected, you can browse your gallery now.', false); break;
      case 'show': isGallery = true; connecting.hidden = true; show(message); break;
      case 'preload': preload(message.urls); break;
      case 'sharp': sharpen(message); break;
      case 'feed': isGallery = true; connecting.hidden = true; feed(message); break;
      case 'seek': seek(message.time); break;
      case 'complete': if (film) { film.duration = message.time; finish(film); } break;
      case 'hello': report({ type: 'hello', version: 3, screen: window.innerWidth + 'x' + window.innerHeight, density: window.devicePixelRatio, loading: loading() }); break;
      case 'view':
        target = { scale: message.scale, x: message.x, y: message.y, rotation: message.rotation };
        if (shown.rotation !== target.rotation) shown = Object.assign({}, target);
        if (!animating) { animating = true; requestAnimationFrame(step); }
        break;
      case 'live-wait': say(message.text || CONNECTING, false); break;
      case 'live-quality': say(message.text || 'Switching to ' + message.name, true); hushSoon(message.changesSize); break;
      case 'live-offer': case 'live-stop': live(message); break;
      case 'play': if (element && element.play) element.play(); break;
      case 'pause': if (element && element.pause) element.pause(); break;
    }
  }

  // An experiment with live pictures. Its code is only loaded when asked for.
  function live(message) {
    isGallery = false;
    if (window.screenlinkLive) { window.screenlinkLive(message, report); return; }
    // It's still loading.
    document.getElementById('live').addEventListener('load', function () { window.screenlinkLive(message, report); });
  }

  // When each part of the page was there, in milliseconds since the TV started to open it.
  var ready = 0, asked = 0;
  function loading() {
    var parts = performance.getEntriesByType('resource').map(function (e) {
      return e.name.replace(/.*\//, '') + ' ' + Math.round(e.startTime) + '-' + Math.round(e.responseEnd);
    });
    var page = performance.getEntriesByType('navigation')[0];
    return (page ? 'page ' + Math.round(page.requestStart) + '-' + Math.round(page.responseEnd) + ', ' : '') + parts.join(', ')
      + ', started ' + Math.round(started) + ', ready ' + Math.round(ready) + ', asked ' + Math.round(asked);
  }
  var started = performance.now();

  window.addEventListener('resize', draw);
  window.screenlinkHandle = handle;    // for testing in a normal browser

  if (window.cast && cast.framework && /CrKey/.test(navigator.userAgent)) {
    var context = cast.framework.CastReceiverContext.getInstance();
    context.addCustomMessageListener(NAMESPACE, function (event) {
      var sender = event.senderId;
      if (!asked) asked = performance.now();
      report = function (data) { try { context.sendCustomMessage(NAMESPACE, sender, data); } catch (error) {} };
      handle(typeof event.data === 'string' ? JSON.parse(event.data) : event.data);
    });
    var options = new cast.framework.CastReceiverOptions();
    options.disableIdleTimeout = true;
    options.skipPlayersLoad = true;
    options.customNamespaces = {};
    options.customNamespaces[NAMESPACE] = cast.framework.system.MessageType.JSON;
    context.addEventListener(cast.framework.system.EventType.READY, function () { ready = performance.now(); });
    // The phone serves the photos and videos, so when it's gone (ScreenLink was closed, say), nothing can go on here.
    context.addEventListener(cast.framework.system.EventType.SENDER_DISCONNECTED, function () {
      if (!isGallery || context.getSenders().length) return;
      if (current && current.element.pause) current.element.pause();
      context.stop();
    });
    context.start(options);
  }
})();
