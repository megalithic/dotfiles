// Minimal stand-in for the parts of HS2's `hs` global this config uses.
// Event codes are CGEventType's (keyDown 10, keyUp 11); a tap event carries it
// as `code` since beta.5 and as `type` on 0.0.15: eventField picks which.

const TYPES = { keyDown: 10, keyUp: 11 };

export function mockHs({ eventField = 'code' } = {}) {
  const hs = {
    tap: null,
    tasks: [],
    canvases: [],
    keycodes: { map: { n: 45, t: 17, c: 8, j: 38, return: 36, escape: 53 } },
    fs: { homeDirectory: () => '/Users/test' },
    eventtap: {
      eventTypes: TYPES,
      emit: true,
      consume: false,
      addWatcher(types, callback) {
        hs.tap = {
          types,
          callback,
          started: false,
          start() {
            this.started = true;

            return this;
          },
          // Like HS2: true once start() ran, whatever macOS did to the tap.
          isEnabled() {
            return this.started;
          },
        };

        return hs.tap;
      },
    },
    // Feeds one event through the tap; returns true when it passes on.
    press(type, keyCode) {
      return hs.tap.callback({ [eventField]: TYPES[type], keyCode });
    },
    // runAsync calls; settle each with its resolve or reject.
    runs: [],
    task: {
      runAsync(path, args) {
        return new Promise((resolve, reject) => hs.runs.push({ path, args, resolve, reject }));
      },
      create(path, args, onTermination) {
        const task = {
          path,
          args,
          onTermination,
          started: false,
          terminated: false,
          inputClosed: false,
          start() {
            this.started = true;

            return this;
          },
          // SIGTERM: like HS2, the termination callback still runs.
          terminate() {
            this.terminated = true;
            this.exit(15, 'uncaughtSignal');
          },
          exit(code, reason = 'exit') {
            this.onTermination?.(code, reason);
          },
          closeInput() {
            this.inputClosed = true;
          },
        };

        hs.tasks.push(task);

        return task;
      },
    },
    screen: { main: () => ({ fullFrame: { x: 0, y: 0, w: 1600, h: 1000 } }) },
    canvas: {
      create(frame) {
        const canvas = {
          frame,
          elements: [],
          shown: false,
          destroyed: false,
          levelName: null,
          level(name) {
            this.levelName = name;

            return this;
          },
          behavior() {
            return this;
          },
          ignoreMouseEvents() {
            return this;
          },
          appendElements(elements) {
            this.elements.push(...elements);

            return this;
          },
          show() {
            this.shown = true;

            return this;
          },
          destroy() {
            this.destroyed = true;
          },
        };

        hs.canvases.push(canvas);

        return canvas;
      },
    },
  };

  return hs;
}
