// Experiment: shows a live picture sent over WebRTC, to measure the delay. Only loaded when a test asks for it.
(function () {
  'use strict';
  var peer = null, view = null, timer = null, tell = function () {};

  function fill(element) {
    if (view) view.remove();
    view = element;
    element.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000;object-fit:contain;z-index:9';
    document.body.appendChild(element);
  }

  // Way 1: normal WebRTC tracks. The picture and its sound arrive as two tracks of one stream.
  var stream = null, options = {}, speaker = null;

  // How evenly pictures appear on the screen, in milliseconds between them.
  var gaps = [], lastShown = 0, shownCount = 0, waits = [], arrivals = [], works = [], lastArrival = 0, lastStamp = 0, countedBefore = 0;
  function watch(video) {
    if (!video.requestVideoFrameCallback) return;
    video.requestVideoFrameCallback(function next(now, data) {
      newestAt = performance.now();
      if (lastShown) gaps.push(data.expectedDisplayTime - lastShown);
      lastShown = data.expectedDisplayTime;
      if (data.receiveTime) waits.push(data.expectedDisplayTime - data.receiveTime);
      shownCount = data.presentedFrames;
      if (data.receiveTime) {
        if (lastArrival) arrivals.push((data.receiveTime - lastArrival) - (data.rtpTimestamp - lastStamp) / 90);
        lastArrival = data.receiveTime; lastStamp = data.rtpTimestamp;
        works.push((data.processingDuration || 0) * 1000);
        recentWork.push((data.processingDuration || 0) * 1000);
        recentWait.push(data.expectedDisplayTime - data.receiveTime);
      }
      if (data.receiveTime) keepBeat(data.receiveTime + (data.processingDuration || 0) * 1000);
      if (view === video) video.requestVideoFrameCallback(next);
    });
  }
  var draws = [], lastDraw = 0;

  // When a piece of a picture is lost for good, the browser waits 2 to 3 seconds before it asks for a complete one. The
  // phone sends at least 4 pictures a second, even of a still screen, so ask much sooner.
  var newestAt = 0, askedAt = 0, stuckTimer = null;
  function watchStuck() {
    var now = performance.now();
    if (!peer || peer.connectionState !== 'connected' || !newestAt || now - newestAt < 600 || now - askedAt < 500) return;
    askedAt = now;
    tell({ type: 'live-stuck' });
  }
  // Tells the phone when to send, so that each picture is ready just before the page draws.
  var ready = [], beats = [], sentBeat = 0;
  function keepBeat(time) {
    ready.push(time);
    if (ready.length < 20 || beats.length < 60) return;
    var steps = Math.round((beats[beats.length - 1] - beats[0]) / middleStep()), period = (beats[beats.length - 1] - beats[0]) / steps;
    var origin = beats[beats.length - 1], x = 0, y = 0;
    var angles = ready.map(function (t) { return ((t - origin) / period - Math.floor((t - origin) / period)) * 2 * Math.PI; });
    angles.forEach(function (a) { x += Math.cos(a); y += Math.sin(a); });
    var mean = Math.atan2(y, x);
    var off = angles.map(function (a) { return Math.atan2(Math.sin(a - mean), Math.cos(a - mean)) / 2 / Math.PI * period; }).sort(function (a, b) { return a - b; });
    var late = off[Math.floor(off.length * 0.9)], position = mean / 2 / Math.PI * period;
    var shift = period - (options.aim === undefined ? 6 : options.aim) - Math.min(late, period / 3) - position;
    shift -= Math.round(shift / period) * period;
    ready = [];
    beatText = 'beat ' + period.toFixed(2) + ' shift ' + Math.round(shift) + ' spread ' + Math.round(late - off[Math.floor(off.length * 0.1)]);
    if (options.aim !== null) tell({ type: 'live-beat', period: period, shift: Math.abs(shift) < 1.5 ? 0 : shift * 0.7, work: middle(recentWork), wait: middle(recentWait) });
    recentWork = []; recentWait = [];
  }
  var beatText = '', recentWork = [], recentWait = [];
  function middle(list) { return list.sort(function (a, b) { return a - b; })[Math.floor(list.length / 2)] || 0; }
  function middleStep() {
    var list = []; for (var i = 1; i < beats.length; i++) list.push(beats[i] - beats[i - 1]);
    return list.sort(function (a, b) { return a - b; })[Math.floor(list.length / 2)];
  }
  function watchPage(now) {
    if (now === beats[beats.length - 1]) return;      // a second round, left from an earlier offer
    beats.push(now); if (beats.length > 300) beats.shift();
    if (lastDraw && draws.length < 400) draws.push(now - lastDraw);
    lastDraw = now;
    if (peer) requestAnimationFrame(watchPage);
  }
  function evenness() {
    var sorted = gaps.slice().sort(function (a, b) { return a - b; }), wait = waits.slice().sort(function (a, b) { return a - b; });
    function at(list, part) { return list.length ? Math.round(list[Math.min(list.length - 1, Math.floor(list.length * part))]) : '-'; }
    function range(list) { list.sort(function (a, b) { return a - b; }); return at(list, 0.05) + '..' + at(list, 0.5) + '..' + at(list, 0.95); }
    var text = (shownCount - countedBefore) + ' really, arrival wobble ' + range(arrivals) + ', decoding ' + range(works) + ', ' + gaps.length + ' shown, middle ' + at(sorted, 0.5) + ', 95% ' + at(sorted, 0.95) + ', longest ' + at(sorted, 1) +
      ', uneven ' + gaps.filter(function (gap) { return gap < 25 || gap > 42; }).length + ', ' + beatText + ', page draws every ' + at(draws.sort(function (a, b) { return a - b; }), 0.5) + ', after arriving ' + at(wait, 0.5) + '-' + at(wait, 0.95);
    gaps = []; waits = []; draws = []; arrivals = []; works = []; countedBefore = shownCount;
    return text;
  }
  function showTrack(event) {
    var hint = (event.track.kind === 'audio' ? options.soundBuffer : options.pictureBuffer) || 0;
    try { event.receiver.playoutDelayHint = hint; } catch (error) {}
    if (event.track.kind === 'audio' && options.split) {      // then the picture doesn't wait for the sound
      var sound = document.createElement('audio');
      sound.srcObject = new MediaStream([event.track]);
      sound.autoplay = true;
      document.body.appendChild(sound);
      speaker = sound;
      return;
    }
    if (stream) { stream.addTrack(event.track); return; }
    stream = new MediaStream([event.track]);
    var video = document.createElement('video');
    video.autoplay = true; video.playsInline = true;
    video.srcObject = stream;
    video.addEventListener('playing', function () { document.getElementById('connecting').hidden = true; });
    fill(video);
    watch(video);
    video.play().catch(function (error) {
      tell({ type: 'live-note', text: 'play: ' + error });
      video.muted = true;                 // rather a silent picture than none
      video.play().catch(function () {});
    });
  }

  // Way 2: H.264 over a data channel, decoded and drawn by this page.
  // Each message is one flag byte (1: key picture, 2: last piece) and a piece of the picture.
  function showChannel(channel, report) {
    var canvas = document.createElement('canvas'), pieces = [], started = false, count = 0;
    canvas.width = 1920; canvas.height = 1080;
    var context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    fill(canvas);
    var decoder = new VideoDecoder({
      output: function (frame) { context.drawImage(frame, 0, 0, 1920, 1080); frame.close(); if (++count === 1) report({ type: 'live-first' }); },
      error: function (error) { report({ type: 'live-error', text: String(error) }); }
    });
    decoder.configure({ codec: 'avc1.640028', optimizeForLatency: true });
    channel.binaryType = 'arraybuffer';
    channel.onmessage = function (event) {
      var data = new Uint8Array(event.data), flags = data[0];
      pieces.push(data.subarray(1));
      if (!(flags & 2)) return;
      var size = pieces.reduce(function (sum, piece) { return sum + piece.length; }, 0), whole = new Uint8Array(size), at = 0;
      pieces.forEach(function (piece) { whole.set(piece, at); at += piece.length; });
      pieces = [];
      if (!started && !(flags & 1)) return;
      started = true;
      if (decoder.state === 'configured') decoder.decode(new EncodedVideoChunk({ type: flags & 1 ? 'key' : 'delta', timestamp: performance.now() * 1000, data: whole }));
    };
  }

  function stats(report) {
    peer.getStats().then(function (all) {
      var sound = '', picture = null;
      all.forEach(function (s) {
        if (s.type === 'inbound-rtp' && (s.kind || s.mediaType) === 'audio') {
          sound = 'sound buffer ' + (s.jitterBufferEmittedCount ? Math.round(s.jitterBufferDelay / s.jitterBufferEmittedCount * 1000) : '-') + ' ms, lost ' + s.packetsLost + ', filled in ' + s.concealedSamples;
        }
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          picture = ({ type: 'live-stats', decoded: s.framesDecoded, dropped: s.framesDropped, received: s.framesReceived, freezes: s.freezeCount, size: s.frameWidth + 'x' + s.frameHeight,
                   buffer: s.jitterBufferEmittedCount ? Math.round(s.jitterBufferDelay / s.jitterBufferEmittedCount * 1000) : null,
                   decode: s.framesDecoded ? Math.round(s.totalDecodeTime / s.framesDecoded * 1000) : null, decoder: s.decoderImplementation });
        }
      });
      if (picture) { picture.sound = sound; picture.even = evenness(); report(picture); }
    }).catch(function () {});
  }

  window.screenlinkLive = function (message, report) {
    if (peer) { peer.close(); clearInterval(timer); if (view) view.remove(); view = null; peer = null; stream = null; if (speaker) speaker.remove(); speaker = null; gaps = []; waits = []; lastShown = 0; lastArrival = 0; countedBefore = 0; ready = []; beats = []; recentWork = []; recentWait = []; }
    options = message;
    tell = report;
    if (message.type !== 'live-offer') {
      document.getElementById('connecting').hidden = true;
      clearInterval(stuckTimer);
      if (message.end === 'blank') location.replace('about:blank');
      if (message.end === 'close') window.close();
      if (message.end === 'context') cast.framework.CastReceiverContext.getInstance().stop();
      return;
    }
    peer = new RTCPeerConnection();
    lastDraw = 0; newestAt = 0;
    clearInterval(stuckTimer); stuckTimer = setInterval(watchStuck, 100);
    requestAnimationFrame(watchPage);
    peer.ontrack = showTrack;
    peer.ondatachannel = function (event) {
      try { showChannel(event.channel, report); } catch (error) { report({ type: 'live-error', text: String(error) }); }
    };
    peer.onconnectionstatechange = function () {
      var label = document.getElementById('connecting'), state = peer && peer.connectionState;
      if (state === 'disconnected') window.screenlinkSay('Connecting…', true);
      if (state === 'connected' && stream && view && view.currentTime > 0) label.hidden = true;
      report({ type: 'live-state', state: state }); };
    report({ type: 'live-info', agent: navigator.userAgent, webCodecs: typeof VideoDecoder });
    peer.setRemoteDescription({ type: 'offer', sdp: message.sdp })
      .then(function () { return peer.createAnswer(); })
      .then(function (answer) { return peer.setLocalDescription(answer); })
      .then(function () {
        return new Promise(function (done) {
          if (peer.iceGatheringState === 'complete') return done();
          peer.onicegatheringstatechange = function () { if (peer.iceGatheringState === 'complete') done(); };
          // Both are on the same network, so the first address is enough. Finding all of them can take much longer.
          peer.onicecandidate = function (event) {
            if (event.candidate && / udp /i.test(event.candidate.candidate)) setTimeout(done, 30);
          };
          setTimeout(done, 1500);
        });
      })
      .then(function () { report({ type: 'live-answer', sdp: peer.localDescription.sdp }); timer = setInterval(stats, 3000, report); })
      .catch(function (error) { report({ type: 'live-error', text: String(error) }); });
  };
})();
