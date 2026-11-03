/**
 * VITRINE 空间音效引擎 (Stage 5.1)
 * 基于 Web Audio API 的全流程程序化声学合成
 * 零外置大体积音频依赖 · 毫秒级低延迟响应 · 模拟高保真实体材质触感
 */

class VitrineAudioEngine {
  private ctx: AudioContext | null = null;
  private isMuted: boolean = false;
  private ambientGain: GainNode | null = null;
  private isAmbientPlaying: boolean = false;

  private initContext() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.ambientGain && this.ctx) {
      this.ambientGain.gain.setTargetAtTime(muted ? 0 : 0.015, this.ctx.currentTime, 0.1);
    }
  }

  public getMuted(): boolean {
    return this.isMuted;
  }

  /**
   * 1. 触觉光标选择音效 (Tactile Select Tick)
   * 极短促、温润的高端微动开关触感，伴随微弱的低通木质底韵
   */
  public playSelect() {
    if (this.isMuted) return;
    this.initContext();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();

    // 双音阶快速滑音制造微动按键质感 (1800Hz -> 600Hz)
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1400, t);
    osc.frequency.exponentialRampToValueAtTime(450, t + 0.028);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, t);

    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(t);
    osc.stop(t + 0.04);
  }

  /**
   * 2. 黑胡桃木层架滑动声 (Wood Shelf Slide)
   * 低频带通滤波白噪声扫频，还原厚实原木沿轨道推拉的温润摩擦
   */
  public playWoodSlide() {
    if (this.isMuted) return;
    this.initContext();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;
    const bufferSize = this.ctx.sampleRate * 0.18;
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.45));
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(320, t);
    filter.frequency.linearRampToValueAtTime(180, t + 0.18);
    filter.Q.setValueAtTime(2.2, t);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);

    noise.start(t);
  }

  /**
   * 3. 实体塑料卡带插入卡槽“咔哒”声 (Cartridge Insertion Snap)
   * 模拟插卡时两个弹片先微触、后锁扣落锁的双脉冲物理声效
   */
  public playCartridgeSnap() {
    if (this.isMuted) return;
    this.initContext();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;

    // 脉冲 1：插入口边缘摩擦
    const osc1 = this.ctx.createOscillator();
    const gain1 = this.ctx.createGain();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(950, t);
    osc1.frequency.exponentialRampToValueAtTime(200, t + 0.018);
    gain1.gain.setValueAtTime(0.09, t);
    gain1.gain.exponentialRampToValueAtTime(0.001, t + 0.02);

    osc1.connect(gain1);
    gain1.connect(this.ctx.destination);
    osc1.start(t);
    osc1.stop(t + 0.025);

    // 脉冲 2：25ms 后的金属触点落锁爆鸣
    const osc2 = this.ctx.createOscillator();
    const gain2 = this.ctx.createGain();
    osc2.type = 'square';
    osc2.frequency.setValueAtTime(2600, t + 0.022);
    osc2.frequency.exponentialRampToValueAtTime(800, t + 0.045);
    gain2.gain.setValueAtTime(0.0001, t);
    gain2.gain.setValueAtTime(0.08, t + 0.022);
    gain2.gain.exponentialRampToValueAtTime(0.0005, t + 0.05);

    osc2.connect(gain2);
    gain2.connect(this.ctx.destination);
    osc2.start(t + 0.022);
    osc2.stop(t + 0.06);
  }

  /**
   * 4. 原版说明书纸张翻动声 (Paper Flip & Rustle)
   * 多重高通/带通白噪声扫频，还原厚铜版纸折页翻开的沙沙声
   */
  public playPaperFlip() {
    if (this.isMuted) return;
    this.initContext();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;
    const duration = 0.22;
    const bufferSize = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);

    for (let i = 0; i < bufferSize; i++) {
      // 模拟纸张两段式翻掀波动
      const env = Math.sin((i / bufferSize) * Math.PI) * (0.8 + 0.2 * Math.random());
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(1200, t);
    filter.frequency.linearRampToValueAtTime(2800, t + duration * 0.5);
    filter.frequency.linearRampToValueAtTime(800, t + duration);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.07, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);

    source.start(t);
  }

  /**
   * 5. 展柜视窗打开 / 焦点聚焦声 (Modal Bloom)
   * 极低调温暖的和弦共鸣，营造步入安静展厅的空气沉浸感
   */
  public playModalOpen() {
    if (this.isMuted) return;
    this.initContext();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;
    const freqs = [220, 277.18, 329.63]; // A大调温暖和弦根音 (A3, C#4, E4)

    freqs.forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.03 / (idx + 1), t + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);

      osc.connect(gain);
      gain.connect(this.ctx.destination);

      osc.start(t);
      osc.stop(t + 0.5);
    });
  }

  /**
   * 6. 视窗关闭返回声 (Modal Dismiss)
   */
  public playModalClose() {
    if (this.isMuted) return;
    this.initContext();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, t);
    osc.frequency.exponentialRampToValueAtTime(220, t + 0.08);

    gain.gain.setValueAtTime(0.04, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(t);
    osc.stop(t + 0.12);
  }

  /**
   * 7. 展馆空间微弱白噪音与 55Hz 电源变压器温润底噪 (Museum Ambient)
   */
  public toggleAmbient(): boolean {
    this.initContext();
    if (!this.ctx) return false;

    if (this.isAmbientPlaying) {
      if (this.ambientGain) {
        this.ambientGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.5);
      }
      this.isAmbientPlaying = false;
      return false;
    }

    const t = this.ctx.currentTime;
    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.setValueAtTime(0.0001, t);
    this.ambientGain.gain.linearRampToValueAtTime(this.isMuted ? 0 : 0.012, t + 1.2);

    // 1. 55Hz 极低频滤波正弦嗡鸣 (模拟老式博物馆射灯镇流器)
    const humOsc = this.ctx.createOscillator();
    humOsc.type = 'sine';
    humOsc.frequency.setValueAtTime(55, t);

    // 2. 空间空气微弱漫射白噪
    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.15;
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    const noiseFilter = this.ctx.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.setValueAtTime(140, t);

    humOsc.connect(this.ambientGain);
    noise.connect(noiseFilter);
    noiseFilter.connect(this.ambientGain);
    this.ambientGain.connect(this.ctx.destination);

    humOsc.start(t);
    noise.start(t);

    this.isAmbientPlaying = true;
    return true;
  }
}

export const sound = new VitrineAudioEngine();
