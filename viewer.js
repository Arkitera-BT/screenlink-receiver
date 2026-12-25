// The TV side: shows one photo or video and follows the phone's pan and zoom.
// Positions are in units of the TV's size (see onTV in Sources/Viewer/ViewState.swift).
(function () {
  'use strict';
  var NAMESPACE = 'urn:x-cast:screenlink.viewer';
  var stage = document.getElementById('stage');
  var connecting = document.getElementById('connecting');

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

  // Ways to zoom a playing video, to compare on a TV: transform, size, layer or canvas.
  var way = 'transform', canvas = null;
  function paint() {
    if (!/canvas/.test(way) || !current || !current.element.pause) { if (canvas) canvas.remove(); canvas = null; return; }
    if (!canvas) { canvas = document.createElement('canvas'); canvas.width = 1920; canvas.height = 1080; canvas.className = 'on'; canvas.style.cssText = 'width:100vw;height:100vh;left:0;top:0'; stage.appendChild(canvas); }
    var c = canvas.getContext('2d'), W = 1920, H = 1080, w = parseFloat(current.element.style.width) / window.innerWidth * W, h = parseFloat(current.element.style.height) / window.innerHeight * H;
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillRect(0, 0, W, H);
    c.translate(W / 2 + shown.x * W, H / 2 + shown.y * H); c.rotate(shown.rotation * Math.PI / 180); c.scale(shown.scale, shown.scale);
    c.drawImage(current.element, -w / 2, -h / 2, w, h);
    requestAnimationFrame(paint);
  }

  function draw() {
    if (!current) return;
    var W = window.innerWidth, H = window.innerHeight;
    var sideways = shown.rotation % 180 !== 0;
    var fit = Math.min(W / (sideways ? current.height : current.width),
                       H / (sideways ? current.width : current.height));
    var w = current.width * fit, h = current.height * fit;
    if (current.frame) {
      // The video file is a 16:9 frame around the picture, so make the element that much larger.
      var inside = Math.min(current.frame.width / current.width, current.frame.height / current.height);
      w = current.frame.width / inside * fit;
      h = current.frame.height / inside * fit;
    }
    var style = current.element.style;
    style.width = w + 'px';
    style.height = h + 'px';
    style.marginLeft = -w / 2 + 'px';
    style.marginTop = -h / 2 + 'px';
    style.transform = 'translate(' + shown.x * W + 'px,' + shown.y * H + 'px) rotate(' +
                      shown.rotation + 'deg) scale(' + shown.scale + ')';
    style.filter = way === 'layer' ? 'brightness(1.001)' : '';
    if (current.element.pause) {
      style.opacity = way === 'canvas-clear' ? 0 : '';
      style.visibility = way === 'canvas-hidden' ? 'hidden' : '';
      if (way === 'canvas-off') current.element.remove(); else if (!current.element.parentNode) stage.appendChild(current.element);
      if (way === 'small') style.transform = 'translate(' + shown.x * W / 2 + 'px,' + shown.y * H / 2 + 'px) scale(' + shown.scale / 5 + ')';
    }
    if (way === 'size' && current.element.pause) {
      style.width = w * shown.scale + 'px';
      style.height = h * shown.scale + 'px';
      style.marginLeft = -w * shown.scale / 2 + shown.x * W + 'px';
      style.marginTop = -h * shown.scale / 2 + shown.y * H + 'px';
      style.transform = 'rotate(' + shown.rotation + 'deg)';
    }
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
    var isVideo = message.kind === 'video';
    var ready = !isVideo && waiting[message.url];
    var element = ready || document.createElement(isVideo ? 'video' : 'img');
    delete waiting[message.url];
    var previous = current && current.element;
    if (previous && previous.pause) {
      previous.pause();
      // Some TVs can only decode one video at a time, so the next one would wait for this one forever.
      if (isVideo) { previous.removeAttribute('src'); previous.load(); }
    }
    current = { element: element, width: message.width, height: message.height, frame: message.frame, id: message.id, full: null };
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
    if (isVideo) {
      element.autoplay = true;
      element.addEventListener('loadeddata', appear);
      ['playing', 'pause', 'ended', 'error', 'seeked'].forEach(function (name) {
        element.addEventListener(name, function () {
          if (current.element === element) report({ type: name === 'seeked' ? 'time' : name, id: message.id, time: element.currentTime, moving: false,
            width: element.videoWidth, height: element.videoHeight, code: element.error ? element.error.code : 0 });
        });
      });
    }
    // Plain src attributes on purpose: this page is HTTPS and the phone serves HTTP.
    // Browsers block fetch() there, but allow images and video from a numeric address.
    if (ready) {
      stage.appendChild(element);
      element.decode().catch(function () {}).then(appear);
    } else {
      if (!isVideo) element.addEventListener('load', appear);
      element.src = message.url;
      stage.appendChild(element);
    }
  }

  // The phone may play the same video, and follows this. TVs say "playing" up to 3 s before the picture moves.
  var lastTime = 0, frames = 0;
  (function count() { frames++; requestAnimationFrame(count); })();
  function note() {
    var r = current.element.getBoundingClientRect();
    return way + ' box ' + [r.left, r.top, r.width, r.height].map(Math.round).join(',') + ' want ' + target.scale + ' shown ' + shown.scale.toFixed(2) +
      ' frames ' + frames + ' ' + document.visibilityState + ' animating ' + animating + ' stage ' + stage.children.length + ' natural ' + current.element.videoWidth + 'x' + current.element.videoHeight;
  }
  setInterval(function () {
    var element = current && current.element;
    if (!element || !element.pause || element.readyState < 2) return;
    var time = element.currentTime;
    report({ type: 'time', id: current.id, time: time, moving: !element.paused && time !== lastTime, note: note() });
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

  function skip(element, seconds) {
    var time = Math.max(0, element.currentTime + seconds);
    if (current.full) {
      // The first copy arrived while it was being converted, and can't jump. This one can.
      element.src = current.full;
      current.full = null;
      element.addEventListener('loadedmetadata', function () {
        element.currentTime = Math.min(element.duration || time, time);
        element.play();
      }, { once: true });
    } else if (isFinite(element.duration)) {
      element.currentTime = Math.min(element.duration, time);
    }
  }

  var isGallery = false;   // not mirroring, which comes back by itself after a lost connection
  function handle(message) {
    var element = current && current.element;
    switch (message.type) {
      case 'ready': isGallery = true; say('Connected, you can browse your gallery now.', false); break;
      case 'show': isGallery = true; connecting.hidden = true; show(message); break;
      case 'test-way': way = message.way; say(message.label, true); draw(); paint(); break;
      case 'preload': preload(message.urls); break;
      case 'sharp': sharpen(message); break;
      case 'full': if (current && message.id === current.id) current.full = message.url; break;
      case 'hello': report({ type: 'hello', version: 3, screen: window.innerWidth + 'x' + window.innerHeight, density: window.devicePixelRatio, loading: loading() }); break;
      case 'view':
        target = { scale: message.scale, x: message.x, y: message.y, rotation: message.rotation };
        if (shown.rotation !== target.rotation) shown = Object.assign({}, target);
        if (!animating) { animating = true; requestAnimationFrame(step); }
        break;
      case 'live-wait': say('Connecting…', false); break;
      case 'live-quality': say('Switching to ' + message.name, true); hushSoon(message.changesSize); break;
      case 'live-offer': case 'live-stop': live(message); break;
      case 'play': if (element && element.play) element.play(); break;
      case 'pause': if (element && element.pause) element.pause(); break;
      case 'skip': if (element && element.pause) skip(element, message.seconds); break;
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
