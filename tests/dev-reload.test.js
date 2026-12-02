'use strict';

const fs = require('fs');
const path = require('path');

describe('npm start en desarrollo', () => {
  test('un segundo inicio recarga la ventana en vez de solo enfocarla', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

    expect(main).toContain("app.on('second-instance'");
    expect(main).toContain('reloadIgnoringCache()');
    expect(main).toContain('clearCache()');
    expect(main).toContain('const APP_PORT = String(process.env.PORT || 3000)');
    expect(main).toContain('${APP_URL}/?v=${Date.now()}');
    expect(main).not.toContain('http://localhost:3000');
    expect(main).toContain('!app.isPackaged');
  });
});
