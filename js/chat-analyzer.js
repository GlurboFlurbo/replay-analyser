/*
 * Collects every chat message per player, for fun.
 *
 * The server sends Sv_Chat (regular game message 3) for each line of chat:
 *   [m_Team, m_ClientId, m_pMessage]
 * The demo stores that message verbatim, so the exact text is known. m_Team is
 * 0 for public chat, 1 for team chat, 2 for a whisper the recording player SENT
 * (m_ClientId is then the receiver) and 3 for a whisper they RECEIVED (m_ClientId
 * is the sender). m_ClientId -1 is the server itself (join/leave notes, finish
 * times ...); those lines are not anybody's chatter and are only counted.
 *
 * Like every other stat, this is what the recording client received: team chat
 * of other teams and other people's whispers are never in the demo.
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const MAX_CLIENTS = 128;
  const SV_CHAT = 3;
  const CHAT_ALL = 0, CHAT_TEAM = 1, CHAT_WHISPER_SEND = 2, CHAT_WHISPER_RECV = 3;
  const PLAYER_LOCAL = 1; // field index in PlayerInfo: 1 = this is the recording player

  const utf8 = new TextDecoder('utf-8');

  /** Names are packed 4 characters per int, each stored as (char + 128). */
  function intsToString(ints, from, count) {
    const bytes = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const v = ints[from + i];
      bytes[i * 4] = ((v >>> 24) & 0xff) - 128;
      bytes[i * 4 + 1] = ((v >>> 16) & 0xff) - 128;
      bytes[i * 4 + 2] = ((v >>> 8) & 0xff) - 128;
      bytes[i * 4 + 3] = (v & 0xff) - 128;
    }
    bytes[bytes.length - 1] = 0;
    let len = 0;
    while (len < bytes.length && bytes[len] !== 0) len++;
    return utf8.decode(bytes.subarray(0, len));
  }

  class ChatCollector {
    constructor() {
      this.names = new Array(MAX_CLIENTS).fill(null);
      this.infoRefs = new Array(MAX_CLIENTS).fill(null); // ClientInfo array last decoded per client
      this.localCid = -1;
      this.players = new Map(); // name -> { name, messages: [[tick, kind, text, to]] }
      this.total = 0;           // attributed messages
      this.server = 0;          // lines from the server itself
      this.unresolved = 0;      // lines from a client id with no known name
      this.firstTick = -1;
    }

    onSnapshot(tick, snap) {
      if (this.firstTick < 0) this.firstTick = tick;
      for (let cid = 0; cid < MAX_CLIENTS; cid++) {
        const info = snap.get(DDA.TYPE_CLIENT_INFO, cid);
        if (info && info !== this.infoRefs[cid]) {
          this.infoRefs[cid] = info;
          this.names[cid] = intsToString(info, 0, 4);
        }
        const pi = snap.get(DDA.TYPE_PLAYER_INFO, cid);
        if (pi && pi[PLAYER_LOCAL] === 1) this.localCid = cid;
      }
    }

    onMessage(tick, msg) {
      if (msg.uuid || msg.id !== SV_CHAT || !msg.bytes) return;
      const bytes = msg.bytes;
      const team = DDA.readVarint(bytes, msg.body);
      if (!team) return;
      const client = DDA.readVarint(bytes, team.p);
      if (!client) return;
      let end = client.p;
      while (end < bytes.length && bytes[end] !== 0) end++;
      const text = utf8.decode(bytes.subarray(client.p, end));

      const cid = client.v;
      if (cid < 0) { this.server++; return; }
      if (cid >= MAX_CLIENTS) return;

      let author = cid, to = null, kind = 'all';
      if (team.v === CHAT_TEAM) kind = 'team';
      else if (team.v === CHAT_WHISPER_SEND) {
        // The recording player whispered to `cid`.
        kind = 'whisper';
        to = this.names[cid];
        author = this.localCid;
      } else if (team.v === CHAT_WHISPER_RECV) {
        kind = 'whisper';
        to = this.localCid >= 0 ? this.names[this.localCid] : null;
      } else if (team.v !== CHAT_ALL) {
        return;
      }

      const name = author >= 0 ? this.names[author] : null;
      if (!name) { this.unresolved++; return; }

      let p = this.players.get(name);
      if (!p) {
        p = { name, messages: [] };
        this.players.set(name, p);
      }
      p.messages.push([tick, kind, text, to]);
      this.total++;
    }

    /** Plain data for the page; players are sorted by message count. */
    result() {
      return {
        total: this.total,
        server: this.server,
        unresolved: this.unresolved,
        firstTick: this.firstTick,
        players: [...this.players.values()]
          .sort((a, b) => b.messages.length - a.messages.length || a.name.localeCompare(b.name)),
      };
    }
  }

  DDA.ChatCollector = ChatCollector;
})(globalThis);
