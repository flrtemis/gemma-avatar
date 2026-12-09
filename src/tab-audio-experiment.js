/** Explicit opt-in only. No microphone, recorder, PCM persistence or network API. */
export class TabAudioExperiment {
  constructor({ mediaDevices = navigator.mediaDevices, origin = location.origin,
    topLevel = window.top === window.self, onStatus = () => {}, onStop = () => {},
    attachAudio = () => {}, detachAudio = () => {} } = {}) {
    Object.assign(this, { mediaDevices, origin, topLevel, onStatus, onStop, attachAudio, detachAudio });
    this.stream = null;
    this.requesting = false;
    this.generation = 0;
    this.attached = false;
  }
  verify(video) {
    const identity = video?.getCaptureHandle?.();
    if (video?.getSettings?.().displaySurface !== 'browser') return false;
    // Selected-tab mode is an explicit broader consent, NOT exact-document verification.
    if (this.selectedTabMode) return true;
    return identity?.origin === this.origin && identity?.handle === this.handle;
  }
  async start(context, { allowSelectedBrowserTab = false } = {}) {
    if (this.requesting || this.stream) throw new Error('An experiment is already active or awaiting permission');
    this.selectedTabMode = allowSelectedBrowserTab === true;
    if (!this.topLevel && !this.selectedTabMode) throw new Error('For in-Arena capture, explicitly allow audio from the selected browser tab, including other Arena audio.');
    if (!this.mediaDevices?.getDisplayMedia) throw new Error('This browser does not expose tab capture here.');
    if (!this.selectedTabMode && !this.mediaDevices?.setCaptureHandleConfig) throw new Error('Exact-tab identity verification is unavailable. Use the explicit selected-browser-tab mode instead.');
    if (!context) throw new Error('Wait for the avatar to finish loading');
    this.requesting = true;
    const generation = ++this.generation;
    try {
      if (!this.selectedTabMode) {
        this.handle = crypto.randomUUID();
        this.mediaDevices.setCaptureHandleConfig({ handle: this.handle, exposeOrigin: true, permittedOrigins: [this.origin] });
      }
      // Called directly within the button gesture, before any await.
      const pending = this.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' },
        audio: { suppressLocalAudioPlayback: false },
        preferCurrentTab: true, selfBrowserSurface: 'include',
        systemAudio: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
      });
      const stream = await pending;
      if (generation !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
      this.stream = stream;
      const video = stream.getVideoTracks()[0];
      if (stream.getVideoTracks().length !== 1 || !this.verify(video) || stream.getAudioTracks().length !== 1) {
        throw new Error(this.selectedTabMode
          ? 'Select a browser tab with Share tab audio enabled. Screens, windows and missing audio are refused.'
          : 'Select this exact preview tab with tab audio enabled. Windows, screens, other tabs, and unverifiable sources are refused.');
      }
      for (const track of stream.getTracks()) track.addEventListener('ended', () => this.stop('Capture ended; text-based lip-sync restored.'));
      video.addEventListener('capturehandlechange', () => {
        if (!this.verify(video)) this.stop('Captured tab identity changed. Capture stopped.');
      });
      await context.resume();
      if (generation !== this.generation) return;
      // Only audio tracks enter Web Audio. Video is never rendered/read; its
      // metadata is retained solely for continuous source identity validation.
      this.source = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      this.analyser = context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.source.connect(this.analyser);
      this.samples = new Float32Array(this.analyser.fftSize);
      this.signalSeen = false;
      this.startedAt = performance.now();
      this.onStatus(this.selectedTabMode
        ? 'Capturing the browser tab YOU SELECTED, potentially including other Arena audio. Exact preview isolation is not verified. Processing locally; no recording or uploads.'
        : 'Capturing verified preview-tab audio locally. Speak a test reply to check for a signal. No audio is saved or uploaded.');
      this.timer = setInterval(() => {
        if (!this.verify(video) || stream.getAudioTracks()[0].readyState !== 'live') {
          this.stop('Source verification failed. Capture stopped.'); return;
        }
        this.analyser.getFloatTimeDomainData(this.samples);
        const rms = Math.sqrt(this.samples.reduce((sum, x) => sum + x * x, 0) / this.samples.length);
        if (rms > 0.003) this.signalSeen = true;
        const elapsed = performance.now() - this.startedAt;
        if (!this.signalSeen && elapsed > 45000) {
          this.stop('No usable audio signal detected within 45 seconds. Capture stopped; Ava may not be included in tab capture.'); return;
        }
        if (elapsed > 300000) { this.stop('Five-minute experiment limit reached. Capture stopped.'); return; }
        this.onStatus(`LOCAL CAPTURE · ${this.selectedTabMode ? 'user-selected tab (not isolated preview)' : 'verified preview tab'} · ${this.signalSeen ? 'audio signal detected' : 'waiting for audio'} · level ${rms.toFixed(4)} · ${this.attached ? 'audio-driven mouth enabled' : 'text-based mouth unchanged'}. Stop at any time. No recording or uploads.`);
      }, 200);
    } catch (error) {
      this.stop(`Capture not started: ${error.message}`);
      throw error;
    } finally { this.requesting = false; }
  }
  useAudio() {
    if (!this.stream || !this.signalSeen || !this.verify(this.stream.getVideoTracks()[0])) throw new Error('A verified source and detected audio signal are required first');
    if (!this.attached) { this.attachAudio(this.source); this.attached = true; }
  }
  stop(message = 'Capture stopped; text-based lip-sync restored.') {
    ++this.generation;
    clearInterval(this.timer);
    if (this.attached) { this.attached = false; try { this.detachAudio(); } catch { /* still stop tracks */ } }
    try { this.source?.disconnect(); } catch { /* already disconnected */ }
    try { this.analyser?.disconnect(); } catch { /* already disconnected */ }
    const stream = this.stream;
    this.stream = null;
    stream?.getTracks().forEach(t => t.stop());
    this.source = null; this.analyser = null;
    this.samples = null; this.signalSeen = false;
    this.onStop();
    this.onStatus(message);
    try { this.mediaDevices?.setCaptureHandleConfig?.({ handle: '', exposeOrigin: false, permittedOrigins: [] }); } catch { /* unavailable in iframe */ }
  }
}
