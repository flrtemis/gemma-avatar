/** Keep the mic indicator, accessible label, and live audio gate in sync. */
export class MicrophoneMuteControl {
  constructor(button, getClient = () => null) {
    this.button = button;
    this.getClient = getClient;
    this.muted = false;
    this.#render();
  }

  #render() {
    const label = this.muted ? "Unmute microphone" : "Mute microphone";
    this.button.classList.toggle("active", this.muted);
    this.button.setAttribute("aria-label", label);
    this.button.setAttribute("title", label);
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this.#render();
    this.getClient()?.setMuted(this.muted);
    return this.muted;
  }

  toggle() {
    return this.setMuted(!this.muted);
  }

  reset() {
    return this.setMuted(false);
  }
}
