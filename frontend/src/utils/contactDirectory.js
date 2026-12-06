/**
 * Tiny in-memory contact directory so call surfaces (CallWindow, incoming notification)
 * can show a saved name without each fetching /api/contacts.
 * Recents/Contacts prime it; anyone can subscribe with useContactName().
 */
import { useEffect, useState } from 'react';
import { fetchAllContacts } from './fetchAllContacts';
import { samePhone } from './phoneFormat';

let contacts = [];
let loadedAt = 0;
let inflight = null;
const listeners = new Set();
export const CONTACTS_CHANGED_EVENT = 'otodial:contacts-changed';

function emit() {
  listeners.forEach((fn) => {
    try {
      fn(contacts);
    } catch {
      /* ignore */
    }
  });
}

export function primeContactDirectory(list) {
  contacts = Array.isArray(list) ? list : [];
  loadedAt = Date.now();
  emit();
}

export async function loadContactDirectory({ force = false } = {}) {
  if (!force && loadedAt && Date.now() - loadedAt < 60_000) return contacts;
  if (inflight) return inflight;
  inflight = fetchAllContacts()
    .then((list) => {
      primeContactDirectory(list);
      return contacts;
    })
    .catch(() => contacts)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function lookupContactName(number) {
  if (!number) return null;
  const hit = contacts.find((c) => samePhone(c?.phoneNumber, number));
  return hit?.name || null;
}

export function notifyContactsChanged() {
  try {
    window.dispatchEvent(new CustomEvent(CONTACTS_CHANGED_EVENT));
  } catch {
    /* ignore */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(CONTACTS_CHANGED_EVENT, () => {
    loadContactDirectory({ force: true });
  });
}

export function useContactName(number) {
  const [name, setName] = useState(() => lookupContactName(number));
  useEffect(() => {
    setName(lookupContactName(number));
    const fn = () => setName(lookupContactName(number));
    listeners.add(fn);
    if (number && typeof localStorage !== 'undefined' && localStorage.getItem('token')) {
      loadContactDirectory().then(fn);
    }
    return () => listeners.delete(fn);
  }, [number]);
  return name;
}
