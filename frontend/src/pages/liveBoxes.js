/**
 * AVENORA — Live guest boxes (host side)
 *
 * Draws the host and every guest into one picture and mixes their sound, so
 * each viewer still receives a single video however many guests there are.
 * Guests get their own sound mix without their own voice, or they would hear
 * themselves echo.
 */

const AVL_MAX_BOXES = 12; // host included; the host's phone has to show and mix them all

/** Box positions for `count` boxes; a short last row is stretched to full width. */
function _avlBoxLayout(count, width, height) {
  const upright = height > width;
  const short   = count <= 2 ? 1 : count <= 6 ? 2 : 3; // boxes across the narrow side
  const cols    = upright ? short : Math.ceil(count / short);
  const rows    = Math.ceil(count / cols);
  return Array.from({ length: count }, (_, i) => {
    const row    = Math.floor(i / cols);
    const inRow  = row === rows - 1 ? count - row * cols : cols;
    const w = width / inRow, h = height / rows;
    return { x: (i - row * cols) * w, y: row * h, w, h };
  });
}

function _avlCreateMixer({ hostStream, hostName, holder }) {
  const canvas  = document.createElement('canvas');
  const ctx     = canvas.getContext('2d');
  const audio   = new (window.AudioContext || window.webkitAudioContext)();
  const viewers = audio.createMediaStreamDestination(); // what viewers hear: everyone
  const guests  = new Map(); // uid → { name, video, source, mix, cam, mic, muted }
  canvas.width = 720; canvas.height = 1280;
  audio.resume().catch(() => {});

  function makeVideo(stream, muted) {
    const video = document.createElement('video');
    video.autoplay = true; video.playsInline = true; video.muted = muted;
    video.srcObject = stream;
    holder.appendChild(video);
    video.play().catch(() => {});
    return video;
  }
  function makeSource(stream) {
    const track = stream.getAudioTracks()[0];
    return track ? audio.createMediaStreamSource(new MediaStream([track])) : null;
  }

  const hostVideo = makeVideo(hostStream, true);
  const hostMic   = makeSource(hostStream);
  hostMic?.connect(viewers);

  // Everyone but the guest themselves hears a guest, unless the host muted them.
  function connectVoice(uid) {
    const { source, muted } = guests.get(uid);
    if (!source || muted) return;
    source.connect(viewers);
    guests.forEach((g, other) => { if (other !== uid) source.connect(g.mix); });
  }

  function drawBox(box, video, name, camOn, micOn) {
    const { x, y, w, h } = box;
    ctx.save();
    ctx.beginPath(); ctx.rect(x + 2, y + 2, w - 4, h - 4); ctx.clip();
    ctx.fillStyle = '#15151f'; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#fff';
    if (camOn && video.videoWidth) {
      const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
      const dw = video.videoWidth * scale, dh = video.videoHeight * scale;
      ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    } else {
      ctx.font = `700 ${Math.round(Math.min(w, h) / 3)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText((name[0] || '?').toUpperCase(), x + w / 2, y + h / 2);
    }
    ctx.font = '600 22px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
    ctx.fillText((micOn ? '' : '🔇 ') + name, x + 12, y + h - 14, w - 24);
    ctx.restore();
  }

  function draw() {
    const upright = !hostVideo.videoWidth || hostVideo.videoHeight >= hostVideo.videoWidth;
    // The host's phone encodes this once per person watching, so use a
    // smaller picture when there are many boxes.
    const [short, long] = guests.size > 3 ? [540, 960] : [720, 1280];
    const [width, height] = upright ? [short, long] : [long, short];
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const boxes = _avlBoxLayout(guests.size + 1, canvas.width, canvas.height);
    const own   = hostVideo.srcObject;
    drawBox(boxes[0], hostVideo, hostName,
      own.getVideoTracks()[0]?.enabled ?? false, own.getAudioTracks()[0]?.enabled ?? false);
    let i = 1;
    guests.forEach(g => drawBox(boxes[i++], g.video, g.name, g.cam, g.mic && !g.muted));
  }
  draw();
  const timer      = setInterval(draw, 1000 / 15);
  const videoTrack = canvas.captureStream(15).getVideoTracks()[0];

  return {
    videoTrack,
    has:   uid => guests.has(uid),
    names: () => [...guests].map(([uid, g]) => ({ uid, name: g.name, muted: g.muted })),
    /** Sound to send to one person: a guest's own voice is left out of theirs. */
    audioTrackFor: uid => (guests.get(uid)?.mix || viewers).stream.getAudioTracks()[0],

    add(uid, name, stream) {
      const mix = audio.createMediaStreamDestination();
      hostMic?.connect(mix);
      guests.forEach(g => { if (!g.muted) g.source?.connect(mix); });
      // The unmuted video element is how the host hears this guest.
      const guest = { name, mix, video: makeVideo(stream, false), source: makeSource(stream), cam: true, mic: true, muted: false };
      guests.set(uid, guest);
      connectVoice(uid);
    },
    /** Host's mute: holds whatever the guest does with their own mic button. */
    setMuted(uid, muted) {
      const guest = guests.get(uid);
      guest.muted = muted;
      guest.video.muted = muted; // what the host hears
      guest.source?.disconnect();
      connectVoice(uid);
    },
    /** The guest reconnected: same box, new media. */
    setStream(uid, stream) {
      const guest = guests.get(uid);
      guest.source?.disconnect();
      guest.source = makeSource(stream);
      guest.video.srcObject = stream;
      guest.video.play().catch(() => {});
      connectVoice(uid);
    },
    setMedia(uid, { cam, mic }) { Object.assign(guests.get(uid), { cam: !!cam, mic: !!mic }); },
    remove(uid) {
      const guest = guests.get(uid);
      if (!guest) return;
      guests.delete(uid);
      guest.source?.disconnect();
      hostMic?.disconnect(guest.mix);
      guests.forEach(g => { if (!g.muted) g.source?.disconnect(guest.mix); });
      guest.video.srcObject = null;
      guest.video.remove();
    },
    setHostStream(stream) { hostVideo.srcObject = stream; hostVideo.play().catch(() => {}); },
    stop() {
      clearInterval(timer);
      [...guests.keys()].forEach(uid => this.remove(uid));
      hostVideo.srcObject = null;
      hostVideo.remove();
      videoTrack.stop();
      audio.close().catch(() => {});
    },
  };
}
