// Sends one picture from this computer to the TV page (viewer.js).
(function () {
  'use strict';
  var APP_ID = 'D54E488D';
  var NAMESPACE = 'urn:x-cast:screenlink.viewer';
  var LIMIT = 60000;       // a Cast message can't be larger than 64 KB
  var picture = null;      // { url, width, height }
  var view = { scale: 1, x: 0, y: 0, rotation: 0 };
  var context = null;
  function el(id) { return document.getElementById(id); }
  function say(text) { el('status').textContent = text; }

  function session() { return context && context.getCurrentSession(); }

  function send(message) {
    var current = session();
    if (!current) return Promise.resolve(false);
    return current.sendMessage(NAMESPACE, message).then(function () { return true; });
  }

  function showOnTV() {
    if (!picture || !session()) return;
    view = { scale: 1, x: 0, y: 0, rotation: 0 };
    send({ type: 'show', kind: 'photo', url: picture.url, width: picture.width, height: picture.height })
      .then(function () { say('Showing on ' + session().getCastDevice().friendlyName + '.'); el('controls').hidden = false; },
            function (error) { say('The TV did not accept the picture (' + error + ').'); });
  }

  // Shrink the picture until it fits in one Cast message.
  function shrink(bitmap) {
    var canvas = document.createElement('canvas');
    for (var side = 1920; side >= 240; side = Math.round(side * 0.8)) {
      var scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      var paint = canvas.getContext('2d');
      paint.fillStyle = '#fff';
      paint.fillRect(0, 0, canvas.width, canvas.height);
      paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (var quality = 0.85; quality >= 0.45; quality -= 0.2) {
        var url = canvas.toDataURL('image/jpeg', quality);
        if (url.length < LIMIT) return { url: url, width: canvas.width, height: canvas.height };
      }
    }
    return null;
  }

  el('file').addEventListener('change', function () {
    var file = this.files[0];
    if (!file) return;
    createImageBitmap(file).then(function (bitmap) {
      picture = shrink(bitmap);
      if (!picture) { say('This picture is too detailed to send.'); return; }
      el('preview').src = picture.url;
      el('preview').hidden = false;
      say('Ready. Select the Cast icon to choose a TV.');
      showOnTV();
    }).catch(function () { say('This file could not be opened as a picture.'); });
  });

  el('controls').addEventListener('click', function (event) {
    var step = 0.1;
    switch (event.target.dataset.do) {
      case 'in': view.scale = Math.min(8, view.scale * 1.5); break;
      case 'out': view.scale = Math.max(1, view.scale / 1.5); break;
      case 'left': view.x -= step; break;
      case 'right': view.x += step; break;
      case 'up': view.y -= step; break;
      case 'down': view.y += step; break;
      case 'rotate': view.rotation = (view.rotation + 90) % 360; break;
      case 'reset': view = { scale: 1, x: 0, y: 0, rotation: 0 }; break;
      default: return;
    }
    send(Object.assign({ type: 'view' }, view)).catch(function (error) { say('The TV did not respond (' + error + ').'); });
  });

  window.__onGCastApiAvailable = function (available) {
    if (!available) { say('Casting is not available. Open this page in Chrome.'); return; }
    context = cast.framework.CastContext.getInstance();
    context.setOptions({ receiverApplicationId: APP_ID, autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
    context.addEventListener(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, function (event) {
      var state = cast.framework.SessionState;
      if (event.sessionState === state.SESSION_STARTED || event.sessionState === state.SESSION_RESUMED) {
        if (picture) showOnTV(); else say('Connected. Now choose a picture.');
      } else if (event.sessionState === state.SESSION_ENDED) {
        el('controls').hidden = true;
        say('Stopped. Select the Cast icon to choose a TV.');
      } else if (event.sessionState === state.SESSION_START_FAILED) {
        say('Could not connect to the TV (' + (event.errorCode || 'unknown reason') + ').');
      }
    });
  };
})();
