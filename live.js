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
  var stream = null;
  function showTrack(event) {
    try { event.receiver.playoutDelayHint = 0; } catch (error) {}
    try { event.receiver.jitterBufferTarget = 0; } catch (error) {}
    if (stream) { stream.addTrack(event.track); return; }
    stream = new MediaStream([event.track]);
    var video = document.createElement('video');
    video.autoplay = true; video.playsInline = true;
    video.srcObject = stream;
    video.addEventListener('playing', function () { document.getElementById('connecting').hidden = true; });
    fill(video);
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
          picture = ({ type: 'live-stats', decoded: s.framesDecoded, dropped: s.framesDropped, size: s.frameWidth + 'x' + s.frameHeight,
                   buffer: s.jitterBufferEmittedCount ? Math.round(s.jitterBufferDelay / s.jitterBufferEmittedCount * 1000) : null,
                   decode: s.framesDecoded ? Math.round(s.totalDecodeTime / s.framesDecoded * 1000) : null, decoder: s.decoderImplementation });
        }
      });
      if (picture) { picture.sound = sound; report(picture); }
    }).catch(function () {});
  }

  window.screenlinkLive = function (message, report) {
    if (peer) { peer.close(); clearInterval(timer); if (view) view.remove(); view = null; peer = null; stream = null; }
    tell = report;
    if (message.type !== 'live-offer') { document.getElementById('connecting').hidden = true; return; }
    peer = new RTCPeerConnection();
    peer.ontrack = showTrack;
    peer.ondatachannel = function (event) {
      try { showChannel(event.channel, report); } catch (error) { report({ type: 'live-error', text: String(error) }); }
    };
    peer.onconnectionstatechange = function () { report({ type: 'live-state', state: peer && peer.connectionState }); };
    report({ type: 'live-info', agent: navigator.userAgent, webCodecs: typeof VideoDecoder });
    peer.setRemoteDescription({ type: 'offer', sdp: message.sdp })
      .then(function () { return peer.createAnswer(); })
      .then(function (answer) { return peer.setLocalDescription(answer); })
      .then(function () {
        return new Promise(function (done) {
          if (peer.iceGatheringState === 'complete') return done();
          peer.onicegatheringstatechange = function () { if (peer.iceGatheringState === 'complete') done(); };
          setTimeout(done, 1500);
        });
      })
      .then(function () { report({ type: 'live-answer', sdp: peer.localDescription.sdp }); timer = setInterval(stats, 3000, report); })
      .catch(function (error) { report({ type: 'live-error', text: String(error) }); });
  };
})();
