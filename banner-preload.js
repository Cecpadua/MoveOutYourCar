'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('banner',{
  measure:size=>ipcRenderer.send('banner-measure',size),
  close:()=>ipcRenderer.send('banner-close'),
  render:callback=>ipcRenderer.on('banner-render',(_e,value)=>callback(value))
});
