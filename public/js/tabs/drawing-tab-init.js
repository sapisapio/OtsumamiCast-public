import { initDrawingHost } from './drawing-host.js';
export async function initDrawingTab(){
  if(!window.DrawingPixels)await import('../drawing-pixels.js');
  if(!window.DrawingBoard)await import('../drawing-board.js');
  if(window.electronAPI?.drawing)await initDrawingHost();
  else {if(!window.initDrawingClient)await import('../drawing-client.js');window.initDrawingClient();}
}
