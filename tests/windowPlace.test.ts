import { describe, expect, it } from 'vitest';
import { CASCADE, cascadePlace, visiblePlace } from '../src/main/windowPlace.js';

const laptop = { x: 0, y: 25, width: 1512, height: 920 };
const monitor = { x: 1512, y: 0, width: 2560, height: 1415 };

describe('visiblePlace', () => {
  it('keeps the saved place while a display shows enough of it', () => {
    const saved = { x: 100, y: 80, width: 1200, height: 800 };
    expect(visiblePlace(saved, [laptop])).toEqual(saved);
    // On a monitor no longer connected.
    expect(visiblePlace({ x: 2000, y: 100, width: 1200, height: 800 }, [laptop])).toBeUndefined();
    // Only a sliver is left on the laptop.
    expect(visiblePlace({ x: 1450, y: 100, width: 1200, height: 800 }, [laptop])).toBeUndefined();
    expect(visiblePlace(null, [laptop])).toBeUndefined();
    expect(visiblePlace(undefined, [laptop])).toBeUndefined();
  });
});

describe('cascadePlace', () => {
  it('a step down and right of the window in front, the same size', () => {
    expect(cascadePlace({ x: 100, y: 80, width: 1200, height: 800 }, [laptop])).toEqual({ x: 100 + CASCADE, y: 80 + CASCADE, width: 1200, height: 800 });
  });

  it("back to the display's edge where the step would cross it, on the display the window is on", () => {
    // Its right edge would leave the laptop: back to the left edge, still a step down.
    expect(cascadePlace({ x: 300, y: 80, width: 1200, height: 800 }, [laptop, monitor])).toEqual({ x: 0, y: 80 + CASCADE, width: 1200, height: 800 });
    // Its bottom would leave the laptop: back to the top of the work area.
    expect(cascadePlace({ x: 100, y: 120, width: 1200, height: 800 }, [laptop, monitor])).toEqual({ x: 100 + CASCADE, y: 25, width: 1200, height: 800 });
    // On the monitor, the monitor's edges count.
    expect(cascadePlace({ x: 1600, y: 40, width: 1440, height: 900 }, [laptop, monitor])).toEqual({ x: 1600 + CASCADE, y: 40 + CASCADE, width: 1440, height: 900 });
  });
});
