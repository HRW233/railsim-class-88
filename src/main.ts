import './styles.css';
import { App } from './app';

const canvas = document.getElementById('scene');
if (!(canvas instanceof HTMLCanvasElement)) {
  throw new Error('Railsim: canvas #scene is missing');
}

try {
  const app = new App(canvas);
  // A read-only handle for the browser console and the acceptance checks.
  (window as unknown as { railsim: App }).railsim = app;
} catch (error) {
  const message = document.getElementById('title');
  if (message) {
    message.innerHTML = `
      <div class="title-wrap">
        <header class="masthead">
          <div class="roundel"><span>!</span></div>
          <div>
            <h1>Railsim could not start</h1>
            <p class="lede">${error instanceof Error ? error.message : 'Unknown error'}</p>
            <p class="footnote">This build needs WebGL 2. Check that hardware acceleration is enabled in the browser.</p>
          </div>
        </header>
      </div>`;
  }
  console.error(error);
}
