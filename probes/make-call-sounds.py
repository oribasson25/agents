#!/usr/bin/env python3
"""
Makes the sounds a voice agent can play on a call (api/_callSounds.js,
mobile/call-sounds.js): typing, paper, and an office's background. Every one
is computed here from noise and simple resonances; nothing is recorded or
taken from anywhere, so there is no licence to keep.

    python3 -m pip install numpy scipy      (and ffmpeg, for the browser's files)
    python3 probes/make-call-sounds.py

Writes api/_callSoundsData.js (8 kHz mu-law, for the phone line) and
mobile/sounds/*.mp3 (for the browser). Each sound is a loop: what runs past
its end comes round to its start, so it repeats with no seam. The browser's
file has PAD seconds of the loop's end before it and of its start after it,
because an mp3 adds a little silence at its edges.
"""
import base64
import json
import os
import subprocess
import sys
import tempfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SR = 24000
PAD = 0.25
rng = np.random.default_rng(8)


def band(x, lo=None, hi=None, order=4):
    """A band of `x`, filtered round the loop (no start, no end)."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    g = np.ones_like(f)
    if lo:
        g *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** (2 * order))
    if hi:
        g *= 1 / np.sqrt(1 + (f / hi) ** (2 * order))
    return np.fft.irfft(np.fft.rfft(x) * g, len(x))


def room(x, rt, wet, lo=150, hi=4000):
    """The room round it: a decaying tail, wrapped round the loop."""
    n = len(x)
    m = min(n, int(rt * 1.5 * SR))
    ir = rng.standard_normal(m) * 10 ** (-3 * np.arange(m) / (rt * SR))
    ir[: int(0.004 * SR)] *= 0.3
    tail = np.zeros(n)
    tail[:m] = ir
    tail = band(tail, lo, hi, 2)
    tail /= np.sqrt(np.sum(tail ** 2))
    return x + wet * np.fft.irfft(np.fft.rfft(x) * np.fft.rfft(tail), n)


def put(out, at, snd, gain=1.0):
    i = (int(at * SR) + np.arange(len(snd))) % len(out)
    np.add.at(out, i, snd * gain)


def ring(f, decay, secs):
    t = np.arange(int(secs * SR)) / SR
    return np.sin(2 * np.pi * f * t + rng.uniform(0, 2 * np.pi)) * np.exp(-t / decay)


def burst(lo, hi, decay, secs):
    n = int(secs * SR)
    x = band(np.concatenate([rng.standard_normal(n), np.zeros(n)]), lo, hi, 2)[:n]
    e = np.exp(-np.arange(n) / SR / decay)
    e[: int(0.0004 * SR)] *= np.linspace(0, 1, int(0.0004 * SR))
    x = x * e
    return x / (np.max(np.abs(x)) + 1e-9)


# ─────────── typing ───────────

def stroke(kind='key'):
    """One key: it hits the bottom, and comes up again a moment later."""
    big = kind != 'key'
    n = int(0.22 * SR)
    out = np.zeros(n)

    def hit(at, gain, up):
        s = np.zeros(int(0.07 * SR))
        k = 1.25 if up else 1.0
        for f, d, a in (
            (rng.uniform(170, 260) * (0.75 if big else 1), 0.016, 0.0 if up else (0.75 if big else 0.42)),
            (rng.uniform(520, 760) * k, 0.010, 0.34),
            (rng.uniform(1150, 1600) * k, 0.0065, 0.42),
            (rng.uniform(2100, 3000) * k, 0.0045, 0.36),
        ):
            r = ring(f, d, 0.07)
            s[: len(r)] += a * r
        c = burst(700, 5200, 0.006 if big else 0.0042, 0.03)
        s[: len(c)] += 0.95 * c
        c = burst(2500, 9000, 0.0016, 0.012)
        s[: len(c)] += 0.5 * c
        i = int(at * SR)
        out[i: i + len(s)] += gain * s[: n - i]

    if rng.random() < 0.5:                       # the finger lands on the key first
        hit(0.0, 0.16, True)
    hit(0.012, 1.0, False)
    hit(0.012 + rng.uniform(0.065, 0.105), rng.uniform(0.2, 0.36), True)
    return out * (1.15 if big else 1.0)


def typing(secs):
    out = np.zeros(int(secs * SR))
    starts = []
    t = 0.02
    while t < secs - 1.0:
        starts.append(t)
        for _ in range(int(rng.integers(2, 5))):                      # a run of words
            for _ in range(int(rng.integers(3, 8))):
                put(out, t, stroke(), rng.uniform(0.55, 1.0))
                t += float(np.clip(rng.lognormal(np.log(0.115), 0.33), 0.06, 0.27))
                if t > secs - 0.5:
                    break
            put(out, t, stroke('space'), rng.uniform(0.6, 0.9))
            t += rng.uniform(0.14, 0.24)
            if t > secs - 0.8:
                break
        t += rng.uniform(0.28, 0.55)                                  # a glance at the screen
    return room(out, 0.16, 0.16, 200, 5000), starts


# ─────────── paper ───────────

def rustle(secs, shape, bright=1.0):
    """Paper moving: many tiny crackles, thick where it bends most, over a soft swish."""
    n = int(secs * SR)
    t = np.linspace(0, 1, n)
    env = shape(t)
    out = np.zeros(n)
    for at in np.flatnonzero(rng.random(n) < env * 900 / SR):
        k = int(rng.uniform(0.0006, 0.0035) * SR)
        g = rng.standard_normal(k) * np.exp(-np.arange(k) / (k / 3)) * rng.pareto(2.6)
        e = min(n, at + k)
        out[at:e] += np.clip(g, -4, 4)[: e - at]
    out = band(np.concatenate([out, np.zeros(n)]), 750, 6500 * bright, 2)[:n]
    swish = band(np.concatenate([rng.standard_normal(n), np.zeros(n)]), 900, 4200 * bright, 2)[:n] * env ** 1.4
    out = out / (np.sqrt(np.mean(out ** 2)) + 1e-9) + 0.55 * swish / (np.sqrt(np.mean(swish ** 2)) + 1e-9)
    fade = int(0.012 * SR)
    out[:fade] *= np.linspace(0, 1, fade)
    out[-fade:] *= np.linspace(1, 0, fade)
    return out * 0.12


def page(out, t):
    """A page turned: lifted, swung over, and laid down."""
    lift = rng.uniform(0.20, 0.30)
    put(out, t, rustle(lift, lambda x: 0.25 + 0.6 * np.sin(np.pi * x) ** 2, 0.8), rng.uniform(0.5, 0.7))
    swing = rng.uniform(0.28, 0.42)
    put(out, t + lift * 0.85, rustle(swing, lambda x: np.sin(np.pi * x ** 0.7) ** 1.5), rng.uniform(0.9, 1.15))
    down = t + lift * 0.85 + swing * 0.9
    put(out, down, burst(160, 1100, 0.022, 0.12), 0.20)
    put(out, down, rustle(0.16, lambda x: (1 - x) ** 2, 0.7), 0.7)
    return down + 0.16


def paper(secs):
    out = np.zeros(int(secs * SR))
    starts = []
    t = 0.02
    k = 0
    while t < secs - 1.3:
        starts.append(t)
        if k % 3 == 2:                                                # a few sheets gone through quickly
            for _ in range(3):
                d = rng.uniform(0.16, 0.24)
                put(out, t, rustle(d, lambda x: np.sin(np.pi * x) ** 1.2, 0.9), rng.uniform(0.7, 1.0))
                t += d + rng.uniform(0.03, 0.09)
        else:
            t = page(out, t)
        t += rng.uniform(0.18, 0.42)
        k += 1
    return room(out, 0.18, 0.14, 200, 5000), starts


# ─────────── the office ───────────

def murmur(secs, f0, seed):
    """Someone talking across the room: a voice's pitch, rhythm and colour, and no words."""
    r = np.random.default_rng(seed)
    n = int(secs * SR)
    hop = int(0.01 * SR)
    frames = n // hop
    amp = np.zeros(frames)
    pitch = np.full(frames, float(f0))
    forms = np.tile([500.0, 1500.0, 2500.0], (frames, 1))
    i = int(r.uniform(0, 2) / 0.01)
    while i < frames - 60:
        for s in range(int(r.integers(4, 13))):                       # a phrase, syllable by syllable
            d = int(r.uniform(0.11, 0.24) / 0.01)
            e = min(frames, i + d)
            if e <= i:
                break
            x = np.linspace(0, np.pi, e - i)
            amp[i:e] = np.maximum(amp[i:e], np.sin(x) ** 0.7 * r.uniform(0.5, 1))
            pitch[i:e] = f0 * (1.12 - 0.022 * s) * r.uniform(0.93, 1.09)
            forms[i:e] = [r.uniform(300, 720), r.uniform(900, 2100), r.uniform(2300, 2800)]
            i = e
        i += int(r.uniform(0.7, 4.5) / 0.01)
    k = np.hanning(9)
    k /= k.sum()
    amp, pitch = np.convolve(amp, k, 'same'), np.convolve(np.pad(pitch, 4, 'edge'), k, 'valid')
    forms = np.stack([np.convolve(np.pad(forms[:, j], 4, 'edge'), k, 'valid') for j in range(3)], 1)
    p = np.repeat(pitch, hop)
    p = np.pad(p, (0, n - len(p)), 'edge')
    phase = np.cumsum(p / SR)
    src = np.diff(np.floor(phase), prepend=0) + 0.02 * r.standard_normal(n)
    win = np.hanning(4 * hop)
    out = np.zeros(n)
    f = np.fft.rfftfreq(4 * hop, 1 / SR)
    for j in range(frames):
        ix = (j * hop + np.arange(4 * hop)) % n
        g = sum(a / (1 + ((f - c) / w) ** 2) for c, w, a in zip(forms[j], (70, 110, 160), (1, 0.55, 0.2)))
        g = g / (1 + (f / 900) ** 1.0)
        out[ix] += np.fft.irfft(np.fft.rfft(src[ix] * win) * g, 4 * hop) * win * amp[j]
    return out / (np.sqrt(np.mean(out ** 2)) + 1e-9)


def office(secs):
    n = int(secs * SR)
    f = np.fft.rfftfreq(n, 1 / SR)
    spec = np.fft.rfft(rng.standard_normal(n))
    # The air conditioning: mostly low, with a little air on top.
    air = np.fft.irfft(spec / np.maximum(f, 60) ** 0.9 * (f > 45), n)
    air = band(air, 70, 2600, 1)
    air /= np.sqrt(np.mean(air ** 2))
    t = np.arange(n) / n
    air *= 1 + 0.08 * np.sin(2 * np.pi * 2 * t) + 0.05 * np.sin(2 * np.pi * 5 * t + 1)

    people = np.zeros(n)
    for f0, seed, g, turn in ((112, 1, 1.0, 0), (196, 2, 0.85, 7.3), (134, 3, 0.7, 15.1), (218, 4, 0.6, 21.7), (101, 5, 0.55, 26.2)):
        people += g * np.roll(murmur(secs, f0, seed), int(turn * SR))
    people = band(people, 180, 1900, 2)
    people = 0.35 * people + room(people, 0.55, 1.0, 150, 2200)      # from across the room
    people /= np.sqrt(np.mean(people ** 2))

    desks = np.zeros(n)
    at = 0.0
    while at < secs - 3:                                             # keyboards at other desks, on and off
        keys, _ = typing(float(rng.uniform(2.5, 4.5)))
        put(desks, at, keys, rng.uniform(0.35, 0.9))
        at += rng.uniform(3.5, 6.5)
    sheets = np.zeros(n)
    for at in (5.2, 18.9, 27.4):                                     # a page, somewhere
        page(sheets, at)
    desks += 0.3 * sheets
    for at in (9.6, 9.6 + 0.31, 22.7):                               # a mouse
        put(desks, at, burst(1200, 5000, 0.003, 0.02), 0.5)
    for i in range(7):                                               # someone walks past
        put(desks, 12.4 + i * 0.53 + rng.uniform(-0.02, 0.02), burst(70, 420, 0.03, 0.15), 0.55 * np.sin(np.pi * (i + 1) / 8))
    desks = band(desks, 90, 3600, 1)
    desks = 0.5 * desks + room(desks, 0.45, 0.8, 150, 3200)
    desks /= np.sqrt(np.mean(desks ** 2))

    return room(0.62 * air + 0.60 * people + 0.42 * desks, 0.3, 0.1), [0.0]


# ─────────── out ───────────

def ulaw(x):
    s = np.clip(np.round(x * 32767), -32635, 32635).astype(int)
    sign = np.where(s < 0, 0x80, 0)
    s = np.abs(s) + 0x84
    exp = np.floor(np.log2(s)).astype(int) - 7
    return (~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0F)) & 0xFF).astype(np.uint8).tobytes()


# secs, and how loud the loop is kept (the level a call plays it at is set where it is played)
SOUNDS = {'typing': (typing, 12.0, 0.055), 'paper': (paper, 12.0, 0.055), 'office': (office, 32.0, 0.08)}


def main():
    outdir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'mobile', 'sounds')
    os.makedirs(outdir, exist_ok=True)
    data = {}
    for name, (make, secs, level) in SOUNDS.items():
        x, starts = make(secs)
        x = band(x, 60, 10000, 2)
        x *= level / np.sqrt(np.mean(x ** 2))
        x = np.tanh(x / 0.75) * 0.75                                 # a key hit hard is rounded off, not clipped
        print(f'{name}: {secs:.0f} s, rms {np.sqrt(np.mean(x ** 2)):.3f}, peak {np.max(np.abs(x)):.2f}, starts {len(starts)}')
        # The phone line: 8 kHz, resampled round the loop.
        r = 3 * SR
        wrapped = np.concatenate([x[-r:], x, x[:r]])
        low = resample_poly(wrapped, 1, 3)[3 * 8000: 3 * 8000 + int(secs * 8000)]
        data[name] = {'starts': [round(s * 1000) for s in starts], 'ulaw': base64.b64encode(ulaw(low)).decode()}
        p = int(PAD * SR)
        with tempfile.TemporaryDirectory() as d:
            wav = os.path.join(d, 'x.wav')
            wavfile.write(wav, SR, np.round(np.concatenate([x[-p:], x, x[:p]]) * 32767).astype(np.int16))
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', '48k', '-ac', '1',
                            '-map_metadata', '-1', os.path.join(outdir, f'{name}.mp3')], check=True)
    with open(os.path.join(ROOT, 'api', '_callSoundsData.js'), 'w') as f:
        f.write('/* The sounds of api/_callSounds.js as the phone line carries them: 8 kHz μ-law loops, in base64, so the\n'
                '   server needs no file beside the code. `starts`: where in the loop (ms) typing or a page begins.\n'
                '   Written by probes/make-call-sounds.py, which makes every one of them; do not edit by hand. */\n'
                'export const CALL_SOUNDS = {\n')
        for name, d in data.items():
            f.write(f"  {name}: {{ starts: {json.dumps(d['starts'])}, ulaw: '{d['ulaw']}' }},\n")
        f.write('};\n')


main()
