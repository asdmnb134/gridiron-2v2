// Keyboard + free mouse cursor (no pointer lock). The cursor position is used to aim.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set();   // keys pressed since last frame
    this.mouse = { left: false, right: false };
    this.leftPressed = false;
    this.rightPressed = false;
    this.cursor = { x: window.innerWidth / 2, y: window.innerHeight * 0.4, seen: false };
    this.wheel = 0;
    this.enabled = false;

    this.onKeyDown = (e) => {
      if (!this.enabled || e.target.tagName === 'INPUT') return;
      if (['Space', 'Tab', 'KeyF', 'KeyE', 'KeyQ', 'KeyC', 'ShiftLeft', 'ShiftRight', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    };
    this.onKeyUp = (e) => { this.keys.delete(e.code); };
    this.onMouseDown = (e) => {
      if (!this.enabled || e.target !== canvas) return;
      if (e.button === 0) { this.mouse.left = true; this.leftPressed = true; }
      if (e.button === 2) { this.mouse.right = true; this.rightPressed = true; }
    };
    this.onMouseUp = (e) => {
      if (e.button === 0) this.mouse.left = false;
      if (e.button === 2) this.mouse.right = false;
    };
    this.onMouseMove = (e) => {
      this.cursor.x = e.clientX;
      this.cursor.y = e.clientY;
      this.cursor.seen = true;
    };
    this.onWheel = (e) => { if (this.enabled) this.wheel += Math.sign(e.deltaY); };
    this.onBlur = () => { this.keys.clear(); this.mouse.left = false; this.mouse.right = false; };
    this.onContext = (e) => { if (this.enabled) e.preventDefault(); };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('wheel', this.onWheel, { passive: true });
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('contextmenu', this.onContext);
    canvas.style.cursor = 'crosshair';
  }

  down(code) { return this.keys.has(code); }
  consumePressed(code) { const p = this.pressed.has(code); this.pressed.delete(code); return p; }

  // cursor in normalized device coordinates (-1..1)
  ndc(out) {
    out.x = (this.cursor.x / window.innerWidth) * 2 - 1;
    out.y = -(this.cursor.y / window.innerHeight) * 2 + 1;
    return out;
  }

  endFrame() {
    this.pressed.clear();
    this.leftPressed = false;
    this.rightPressed = false;
    this.wheel = 0;
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('contextmenu', this.onContext);
    this.canvas.style.cursor = '';
  }
}
