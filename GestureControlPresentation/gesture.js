/**
 * Pure gesture recognition engine for HandDeck.
 * Coordinates follow MediaPipe normalized space [0..1]; X is mirrored (1 - x)
 * so movements match the user's mirrored webcam preview.
 */

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const PALM_INDICES = [0, 5, 9, 13, 17];

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isFingerExtended(lm, mcpIdx, pipIdx, tipIdx) {
  const wrist = lm[0];
  const dTip = dist2D(wrist, lm[tipIdx]);
  const dPip = dist2D(wrist, lm[pipIdx]);
  const dMcp = dist2D(wrist, lm[mcpIdx]);
  return dTip > dPip * 1.12 && dTip > dMcp * 1.32;
}

function isFingerCurled(lm, pipIdx, tipIdx) {
  const wrist = lm[0];
  return dist2D(wrist, lm[tipIdx]) < dist2D(wrist, lm[pipIdx]) * 1.06;
}

/**
 * Classify a 21-point MediaPipe hand landmark array into a discrete posture.
 */
export function classifyPosture(landmarks) {
  if (!landmarks || landmarks.length < 21) {
    return "NONE";
  }

  const wrist = landmarks[0];
  const palmSize = dist2D(wrist, landmarks[9]);
  if (palmSize < 1e-4) {
    return "NONE";
  }

  const indexExt = isFingerExtended(landmarks, 5, 6, 8);
  const middleExt = isFingerExtended(landmarks, 9, 10, 12);
  const ringExt = isFingerExtended(landmarks, 13, 14, 16);
  const pinkyExt = isFingerExtended(landmarks, 17, 18, 20);

  const indexCurled = isFingerCurled(landmarks, 6, 8);
  const middleCurled = isFingerCurled(landmarks, 10, 12);
  const ringCurled = isFingerCurled(landmarks, 14, 16);
  const pinkyCurled = isFingerCurled(landmarks, 18, 20);

  // Thumbs Up: all four fingers curled, thumb extended upward away from knuckles
  const thumbDistPalm = dist2D(landmarks[4], landmarks[9]);
  const thumbDistIndexMcp = dist2D(landmarks[4], landmarks[5]);
  const thumbDistMcp = dist2D(landmarks[4], landmarks[2]);
  const thumbIpDistMcp = dist2D(landmarks[3], landmarks[2]);
  const thumbRise = landmarks[2].y - landmarks[4].y;
  const thumbSide = Math.abs(landmarks[4].x - landmarks[2].x);
  const thumbExtendedUp =
    thumbDistPalm > palmSize * 0.85 &&
    thumbDistIndexMcp > palmSize * 0.55 &&
    thumbDistMcp > thumbIpDistMcp * 1.15 &&
    landmarks[4].y < landmarks[3].y &&
    landmarks[4].y < landmarks[2].y &&
    landmarks[4].y < landmarks[5].y &&
    thumbRise > thumbSide * 0.85;

  // Fist: all four fingers curled and thumb tucked near the palm (not thumbs up)
  const thumbNearPalm = dist2D(landmarks[4], landmarks[9]) < palmSize * 1.05;
  if (indexCurled && middleCurled && ringCurled && pinkyCurled && thumbNearPalm && !thumbExtendedUp) {
    return "FIST";
  }

  if (indexCurled && middleCurled && ringCurled && pinkyCurled && thumbExtendedUp) {
    return "THUMBS_UP";
  }

  // Index Point: index clearly extended, middle/ring/pinky closed
  const indexDominatesMiddle = dist2D(wrist, landmarks[8]) > dist2D(wrist, landmarks[12]) * 1.15;
  if (indexExt && !middleExt && !ringExt && !pinkyExt && indexDominatesMiddle) {
    return "POINT";
  }

  // V Sign (Highlighter): index and middle extended, ring and pinky folded
  if (indexExt && middleExt && !ringExt && !pinkyExt && ringCurled && pinkyCurled) {
    return "HIGHLIGHT";
  }

  // Open Palm: all four main fingers extended
  if (indexExt && middleExt && ringExt && pinkyExt) {
    return "OPEN_PALM";
  }

  return "NEUTRAL";
}

export function getMirroredPalmCenter(landmarks) {
  let sx = 0;
  let sy = 0;
  for (const idx of PALM_INDICES) {
    sx += 1 - landmarks[idx].x;
    sy += landmarks[idx].y;
  }
  return {
    x: sx / PALM_INDICES.length,
    y: sy / PALM_INDICES.length,
  };
}

function normalizeHandsInput(handsInput) {
  if (!handsInput || !Array.isArray(handsInput) || handsInput.length === 0) {
    return [];
  }
  // Support single-hand [21 pts] input as well as [[21 pts], ...]
  if (typeof handsInput[0]?.x === "number") {
    return handsInput.length >= 21 ? [handsInput] : [];
  }
  return handsInput.filter((h) => Array.isArray(h) && h.length >= 21);
}

export class GestureEngine {
  constructor(options = {}) {
    this.config = {
      swipeWindowMs: 380,
      minSwipeTimeMs: 70,
      minSwipeDistance: 0.18,
      horizontalDominance: 1.55,
      swipeCooldownMs: 950,
      palmGraceMs: 120,
      fistHoldMs: 1000,
      fistGraceMs: 140,
      laserMargin: 0.12,
      laserSmoothing: 0.38,
      minZoom: 1,
      maxZoom: 3,
      zoomSensitivity: 5.5,
      zoomSmoothing: 0.28,
      twoHandDeadzone: 0.004,
      postTwoHandSwipeSuppressMs: 350,
      thumbsUpHoldMs: 1000,
      thumbsUpGraceMs: 140,
      partyCooldownMs: 3000,
      ...options,
    };

    this.isLocked = false;
    this.swipeHistory = [];
    this.lastPalmTime = -Infinity;
    this.cooldownUntil = -Infinity;
    this.twoHandSwipeSuppressUntil = -Infinity;
    this.fistHoldStart = null;
    this.fistLastSeen = -Infinity;
    this.fistAwaitRelease = false;
    this.nonFistSince = -Infinity;
    this.thumbsUpHoldStart = null;
    this.thumbsUpLastSeen = -Infinity;
    this.thumbsUpAwaitRelease = false;
    this.nonThumbsUpSince = -Infinity;
    this.partyCooldownUntil = -Infinity;
    this.laserPos = null;
    this.highlightPos = null;
    this.zoom = this.config.minZoom;
    this.zoomTarget = this.config.minZoom;
    this.prevTwoHandDist = null;
  }

  setLocked(locked) {
    this.isLocked = Boolean(locked);
    this.swipeHistory = [];
    this.laserPos = null;
    this.highlightPos = null;
    this.fistHoldStart = null;
    this.thumbsUpHoldStart = null;
    this.prevTwoHandDist = null;
  }

  resetZoom(immediate = true) {
    this.zoomTarget = this.config.minZoom;
    if (immediate) {
      this.zoom = this.config.minZoom;
    }
    this.prevTwoHandDist = null;
  }

  notifyPartyPopper(nowMs) {
    this.partyCooldownUntil = Math.max(
      this.partyCooldownUntil,
      nowMs + this.config.partyCooldownMs
    );
    this.thumbsUpHoldStart = null;
  }

  _mapMirroredTip(tip, prevPos) {
    const mx = 1 - tip.x;
    const my = tip.y;
    const m = this.config.laserMargin;
    const tx = clamp((mx - m) / (1 - 2 * m), 0, 1);
    const ty = clamp((my - m) / (1 - 2 * m), 0, 1);

    if (!prevPos) {
      return { x: tx, y: ty };
    }
    const a = this.config.laserSmoothing;
    return {
      x: prevPos.x + (tx - prevPos.x) * a,
      y: prevPos.y + (ty - prevPos.y) * a,
    };
  }

  _stepZoomSmoothing() {
    this.zoom += (this.zoomTarget - this.zoom) * this.config.zoomSmoothing;
    if (Math.abs(this.zoom - this.zoomTarget) < 0.002) {
      this.zoom = this.zoomTarget;
    }
    return this.zoom;
  }

  update(handsInput, nowMs) {
    const hands = normalizeHandsInput(handsInput);
    const handCount = hands.length;
    const primaryHand = handCount >= 1 ? hands[0] : null;
    const postures = hands.map((h) => classifyPosture(h));
    const posture = postures[0] || "NONE";

    let swipe = null;
    let lockToggled = false;
    let fistProgress = 0;
    let thumbsUpProgress = 0;
    let partyPopper = false;

    // 1. Fist 1-second hold (single fist or all visible hands are fists)
    const isFistHoldActive =
      (handCount === 1 && posture === "FIST") ||
      (handCount >= 2 && postures.every((p) => p === "FIST"));

    if (isFistHoldActive) {
      this.fistLastSeen = nowMs;
      this.nonFistSince = -Infinity;

      if (!this.fistAwaitRelease) {
        if (this.fistHoldStart === null) {
          this.fistHoldStart = nowMs;
        }
        const elapsed = nowMs - this.fistHoldStart;
        fistProgress = clamp(elapsed / this.config.fistHoldMs, 0, 1);

        if (elapsed >= this.config.fistHoldMs) {
          this.isLocked = !this.isLocked;
          lockToggled = true;
          this.fistAwaitRelease = true;
          this.fistHoldStart = null;
          this.swipeHistory = [];
          this.laserPos = null;
          this.highlightPos = null;
          this.thumbsUpHoldStart = null;
          this.prevTwoHandDist = null;
          fistProgress = 0;
        }
      }
    } else {
      if (this.nonFistSince === -Infinity) {
        this.nonFistSince = nowMs;
      }
      if (nowMs - this.fistLastSeen > this.config.fistGraceMs) {
        this.fistHoldStart = null;
      }
      if (this.fistAwaitRelease && nowMs - this.nonFistSince >= this.config.fistGraceMs) {
        this.fistAwaitRelease = false;
      }
    }

    // 2. If locked, ignore zoom, highlight, swipe, laser, and thumbs up
    if (this.isLocked) {
      this.swipeHistory = [];
      this.laserPos = null;
      this.highlightPos = null;
      this.thumbsUpHoldStart = null;
      this.prevTwoHandDist = null;
      const zoom = this._stepZoomSmoothing();
      const label = fistProgress > 0
        ? `UNLOCKING ${Math.round(fistProgress * 100)}%`
        : "LOCKED";
      return {
        posture,
        postures,
        handCount,
        isLocked: true,
        swipe: null,
        lockToggled,
        fistProgress,
        thumbsUpProgress: 0,
        partyPopper: false,
        cooldownProgress: 0,
        laser: null,
        highlight: null,
        zoom,
        isZooming: false,
        label,
      };
    }

    // 3. Two-hand mode: zoom slide (1x to 3x) and ignore swipes
    if (handCount >= 2) {
      this.swipeHistory = [];
      this.laserPos = null;
      this.highlightPos = null;
      this.thumbsUpHoldStart = null;
      this.twoHandSwipeSuppressUntil = nowMs + this.config.postTwoHandSwipeSuppressMs;

      const c0 = getMirroredPalmCenter(hands[0]);
      const c1 = getMirroredPalmCenter(hands[1]);
      const handDist = Math.hypot(c0.x - c1.x, c0.y - c1.y);

      if (!isFistHoldActive) {
        if (this.prevTwoHandDist !== null) {
          const deltaDist = handDist - this.prevTwoHandDist;
          if (Math.abs(deltaDist) > this.config.twoHandDeadzone) {
            this.zoomTarget = clamp(
              this.zoomTarget + deltaDist * this.config.zoomSensitivity,
              this.config.minZoom,
              this.config.maxZoom
            );
          }
        }
        this.prevTwoHandDist = handDist;
      } else {
        this.prevTwoHandDist = null;
      }

      const zoom = this._stepZoomSmoothing();
      let label = `ZOOM ${zoom.toFixed(1)}x`;
      if (fistProgress > 0) {
        label = `LOCKING ${Math.round(fistProgress * 100)}%`;
      }

      return {
        posture,
        postures,
        handCount,
        isLocked: false,
        swipe: null,
        lockToggled,
        fistProgress,
        thumbsUpProgress: 0,
        partyPopper: false,
        cooldownProgress: 0,
        laser: null,
        highlight: null,
        zoom,
        isZooming: !isFistHoldActive,
        label,
      };
    }

    // Leaving two-hand mode: reset anchor distance so next two-hand entry is smooth
    this.prevTwoHandDist = null;

    // 4. Thumbs up 1-second hold for party popper (single hand, 3s cooldown)
    const inPartyCooldown = nowMs < this.partyCooldownUntil;
    if (handCount === 1 && posture === "THUMBS_UP" && !inPartyCooldown) {
      this.thumbsUpLastSeen = nowMs;
      this.nonThumbsUpSince = -Infinity;

      if (!this.thumbsUpAwaitRelease) {
        if (this.thumbsUpHoldStart === null) {
          this.thumbsUpHoldStart = nowMs;
        }
        const elapsed = nowMs - this.thumbsUpHoldStart;
        thumbsUpProgress = clamp(elapsed / this.config.thumbsUpHoldMs, 0, 1);

        if (elapsed >= this.config.thumbsUpHoldMs) {
          partyPopper = true;
          this.partyCooldownUntil = nowMs + this.config.partyCooldownMs;
          this.thumbsUpAwaitRelease = true;
          this.thumbsUpHoldStart = null;
          thumbsUpProgress = 0;
        }
      }
    } else {
      if (this.nonThumbsUpSince === -Infinity) {
        this.nonThumbsUpSince = nowMs;
      }
      if (inPartyCooldown || nowMs - this.thumbsUpLastSeen > this.config.thumbsUpGraceMs) {
        this.thumbsUpHoldStart = null;
      }
      if (this.thumbsUpAwaitRelease && nowMs - this.nonThumbsUpSince >= this.config.thumbsUpGraceMs) {
        this.thumbsUpAwaitRelease = false;
      }
    }

    // 5. Laser pointer (single hand index point) & Highlighter (V sign)
    if (handCount === 1 && posture === "POINT" && primaryHand) {
      this.swipeHistory = [];
      this.laserPos = this._mapMirroredTip(primaryHand[8], this.laserPos);
      this.highlightPos = null;
    } else if (handCount === 1 && posture === "HIGHLIGHT" && primaryHand) {
      this.swipeHistory = [];
      this.laserPos = null;
      this.highlightPos = this._mapMirroredTip(primaryHand[8], this.highlightPos);
    } else {
      this.laserPos = null;
      this.highlightPos = null;
    }

    // 6. Open palm swipe detection (single hand, suppressed briefly after 2-hand view)
    const inSwipeCooldown = nowMs < this.cooldownUntil;
    const swipeSuppressed = inSwipeCooldown || nowMs < this.twoHandSwipeSuppressUntil;
    const swipeCooldownProgress = inSwipeCooldown
      ? clamp((this.cooldownUntil - nowMs) / this.config.swipeCooldownMs, 0, 1)
      : 0;

    if (handCount === 1 && posture === "OPEN_PALM" && primaryHand) {
      this.lastPalmTime = nowMs;

      if (!swipeSuppressed) {
        const center = getMirroredPalmCenter(primaryHand);
        this.swipeHistory.push({ t: nowMs, x: center.x, y: center.y });

        const cutoff = nowMs - this.config.swipeWindowMs;
        while (this.swipeHistory.length > 0 && this.swipeHistory[0].t < cutoff) {
          this.swipeHistory.shift();
        }

        for (let i = 0; i < this.swipeHistory.length; i++) {
          const sample = this.swipeHistory[i];
          const dt = nowMs - sample.t;
          if (dt < this.config.minSwipeTimeMs) {
            break;
          }
          const dx = center.x - sample.x;
          const dy = center.y - sample.y;
          const absDx = Math.abs(dx);
          const absDy = Math.abs(dy);

          if (
            absDx >= this.config.minSwipeDistance &&
            absDx >= absDy * this.config.horizontalDominance
          ) {
            swipe = dx < 0 ? "next" : "prev";
            this.cooldownUntil = nowMs + this.config.swipeCooldownMs;
            this.swipeHistory = [];
            break;
          }
        }
      }
    } else if (nowMs - this.lastPalmTime > this.config.palmGraceMs) {
      this.swipeHistory = [];
    }

    const zoom = this._stepZoomSmoothing();

    // 7. Status label
    let label = "READY";
    if (partyPopper) {
      label = "PARTY POPPER";
    } else if (swipe === "next") {
      label = "SWIPE NEXT";
    } else if (swipe === "prev") {
      label = "SWIPE PREV";
    } else if (fistProgress > 0) {
      label = `LOCKING ${Math.round(fistProgress * 100)}%`;
    } else if (thumbsUpProgress > 0) {
      label = `PARTY ${Math.round(thumbsUpProgress * 100)}%`;
    } else if (posture === "HIGHLIGHT") {
      label = "Highlight";
    } else if (inSwipeCooldown) {
      label = "COOLDOWN";
    } else if (posture === "OPEN_PALM") {
      label = "OPEN PALM";
    } else if (posture === "POINT") {
      label = "LASER POINT";
    } else if (posture === "THUMBS_UP") {
      label = inPartyCooldown ? "PARTY COOLDOWN" : "THUMBS UP";
    } else if (posture === "FIST") {
      label = "FIST";
    } else if (posture === "NEUTRAL") {
      label = "HAND DETECTED";
    } else {
      label = "NO HAND";
    }

    return {
      posture,
      postures,
      handCount,
      isLocked: false,
      swipe,
      lockToggled,
      fistProgress,
      thumbsUpProgress,
      partyPopper,
      cooldownProgress: swipeCooldownProgress,
      laser: this.laserPos ? { ...this.laserPos } : null,
      highlight: this.highlightPos ? { ...this.highlightPos } : null,
      zoom,
      isZooming: false,
      label,
    };
  }
}
