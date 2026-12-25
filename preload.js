'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('desktop',{
  request:(path,body)=>ipcRenderer.invoke('control-request',path,body),
  lan:value=>ipcRenderer.invoke('lan-control',value),
  onState:callback=>ipcRenderer.on('control-state-changed',()=>callback()),
  copy:text=>ipcRenderer.invoke('control-copy',text)
});
