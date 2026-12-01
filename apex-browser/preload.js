'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Safe IPC only: the renderer never gets Node/Electron access directly.
// Every call goes through one of the named channels below and returns
// the { ok, data } / { ok: false, error } envelope from main.js.
function call(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('apex', {
  profiles: {
    list: () => call('apex:profiles:list'),
    get: (id) => call('apex:profiles:get', id),
    create: (input) => call('apex:profiles:create', input),
    update: (id, patch) => call('apex:profiles:update', id, patch),
    delete: (id) => call('apex:profiles:delete', id),
    clone: (id) => call('apex:profiles:clone', id),
    disable: (id, disabled) => call('apex:profiles:disable', id, disabled),
    moveToGroup: (id, group) => call('apex:profiles:move-group', id, group),
    launch: (id) => call('apex:profiles:launch', id),
    stop: (id) => call('apex:profiles:stop', id),
    limit: () => call('apex:profiles:limit'),
    // V1.1 — Gmail accounts (max 3 per profile, label + login state only).
    gmail: {
      list: (id) => call('apex:profiles:gmail:list', id),
      add: (id, account) => call('apex:profiles:gmail:add', id, account),
      remove: (id, accountIdOrEmail) => call('apex:profiles:gmail:remove', id, accountIdOrEmail),
      switch: (id, accountIdOrEmail) => call('apex:profiles:gmail:switch', id, accountIdOrEmail),
      active: (id) => call('apex:profiles:gmail:active', id),
    },
  },
  proxy: {
    check: (proxy) => call('apex:proxy:check', proxy),
  },
  settings: {
    get: () => call('apex:settings:get'),
    load: () => call('apex:settings:get'),
    save: (settings) => call('apex:settings:save', settings),
    plans: () => call('apex:settings:plans'),
    getPlans: () => call('apex:settings:plans'),
  },
  fingerprint: {
    generate: (profile) => call('apex:fingerprint:generate', profile),
  },
  shell: {
    openExternal: (url) => call('apex:shell:open-external', url),
    edition: () => call('apex:shell:edition'),
    onProfileStatus: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, payload) => cb(payload);
      ipcRenderer.on('apex:profile-status', listener);
      return () => ipcRenderer.removeListener('apex:profile-status', listener);
    },
  },
});
