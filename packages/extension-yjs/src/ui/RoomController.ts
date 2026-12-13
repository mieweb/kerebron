import {
  generateBlankUser,
  generateRandomUser,
  User,
} from '@kerebron/editor/user';

export class RoomController extends EventTarget {
  roomIDs: Set<string> = new Set();
  roomID = '';
  user: User = generateBlankUser();
  hashCallback: EventListenerOrEventListenerObject | undefined;

  constructor() {
    super();
  }

  async init() {
    this.hashCallback = () => this.hashChange();
    globalThis.addEventListener('hashchange', this.hashCallback);
    await this.fetch();
    this.hashChange();

    globalThis.addEventListener('kerebron:user-change', (event) => {
      if (event instanceof CustomEvent && event.detail.user) {
        this.user = event.detail.user;
        localStorage.setItem('kerebron:user', JSON.stringify(this.user));
      }
    });

    globalThis.addEventListener('kerebron:user-logout', () => {
      this.user = generateBlankUser();
      localStorage.removeItem('kerebron:user');
    });
  }

  async fetch() {
    // <a :href="'#room:' + id">{{ id }}</a>
    const response = await fetch('/api/rooms');
    this.roomIDs = new Set(await response.json());

    const stored = localStorage.getItem('kerebron:user');
    if (stored) {
      this.user = JSON.parse(stored);
    } else {
      this.user = generateRandomUser();
      this.onUserChange();
    }
  }

  hashChange() {
    const location = (globalThis.parent.location !== globalThis.location)
      ? globalThis.parent.location
      : globalThis.location;
    if (location.hash.startsWith('#room:')) {
      this.roomID = location.hash.substring('#room:'.length);
      this.roomIDs.add(this.roomID);
      this.onRoomChange();
    }
  }

  onRoomChange() {
    if (!this.roomID) {
      return;
    }
    const location = (globalThis.parent.location !== globalThis.location)
      ? globalThis.parent.location
      : globalThis.location;
    location.hash = 'room:' + this.roomID;
    const event = new CustomEvent('kerebron:room-change', {
      detail: this.roomID,
    });
    this.dispatchEvent(event);
  }

  onLogout() {
    sessionStorage?.removeItem('kerebron:oidc-credentials');
    const event = new CustomEvent('kerebron:user-logout', {});
    globalThis.dispatchEvent(event);
  }

  onUserChange() {
    const event = new CustomEvent('kerebron:user-change', {
      detail: this.user,
    });
    globalThis.dispatchEvent(event);
  }

  async newRoom() {
    const response = await fetch('/api/rooms', { method: 'POST' });
    this.roomID = await response.json();
    this.roomIDs.add(this.roomID);
    this.onRoomChange();
  }

  bindEvents(target: EventTarget) {
    target.addEventListener('submit', (event) => {
      event.preventDefault();
      this.onUserChange();
    });
    target.addEventListener('click', (event) => {
      if (event.target && 'name' in event.target) {
        event.stopPropagation();

        const form: HTMLFormElement = (event.target as unknown as HTMLElement)
          .closest('form')!;

        switch (event.target.name) {
          case 'change-name-button':
            this.user.name =
              form.querySelector('user-input')?.getAttribute('value') ||
              this.user.name;
            this.onUserChange();
            break;
          case 'logout-button':
            this.onLogout();
            break;
          case 'new-room-button':
            this.newRoom();
            break;
        }
      }
    }, true);

    target.addEventListener('change', (event) => {
      if (event.target && 'name' in event.target) {
        event.stopPropagation();
        switch (event.target.name) {
          case 'room-select':
            if (!(event.target as HTMLSelectElement).value) {
              return;
            }
            this.roomID = (event.target as HTMLSelectElement).value;
            this.onRoomChange();
            break;
          case 'user-input':
            if (!(event.target as HTMLInputElement).value) {
              return;
            }

            if (!this.user.id) {
              this.user = generateRandomUser();
            }
            this.user.name = (event.target as HTMLInputElement).value;
            this.onUserChange();
            break;
        }
      }
    }, true);
  }

  destroy() {
    if (this.hashCallback) {
      globalThis.addEventListener('hashchange', this.hashCallback);
      this.hashCallback = undefined;
    }
  }
}
