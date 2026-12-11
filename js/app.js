/* AI 비서실 대시보드
 * - Google 로그인 게이트: 세션 토큰은 sessionStorage에만 저장
 * - 탭 1 비서실 지시: 대상 선택 → 1회 질문, 25초 폴링, 화면에 띄우면 즉시 ack
 * - 탭 2 에이전트 채팅방: 28초 피드 동기화, 3인 말풍선, 1회 질문 / 자동 회의 토글
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  var GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "");

  var KEYS = {
    session: "aiOffice.session",
    mode: "aiOffice.mode",
    turns: "aiOffice.meetingTurns"
  };
  var POLL_MS = { office: 25000, room: 28000 };
  var NAMES = { muse: "메타 뮤즈", pickle: "피클AI" };
  var AVATARS = { muse: "🎭", pickle: "🥒" };

  /* ----------------------------------------------------------- storage */
  var store = {
    get: function (key) {
      try {
        return window.sessionStorage.getItem(key);
      } catch (err) {
        return null;
      }
    },
    set: function (key, value) {
      try {
        window.sessionStorage.setItem(key, value);
      } catch (err) {
        /* 사생활 보호 모드에서는 저장하지 않는다 */
      }
    },
    remove: function (key) {
      try {
        window.sessionStorage.removeItem(key);
      } catch (err) {
        /* ignore */
      }
    }
  };

  function readSession() {
    var raw = store.get(KEYS.session);
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expiresAt && Date.now() / 1000 > Number(parsed.expiresAt)) return null;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  var state = {
    session: readSession(),
    preview: false,
    tab: "office",
    mode: store.get(KEYS.mode) === "meeting" ? "meeting" : "single",
    turns: pickTurns(store.get(KEYS.turns)),
    feed: [],
    clearedIds: {},
    undoStack: [],
    officeReplies: [],
    timers: {},
    busy: false
  };

  function pickTurns(value) {
    var turns = Number(value);
    return turns === 4 || turns === 6 || turns === 8 ? turns : 4;
  }

  /* ------------------------------------------------------------- utils */
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function timeLabel(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  var toastTimer = null;
  function toast(message) {
    var node = $("toast");
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      node.hidden = true;
    }, 2600);
  }

  function friendlyError(error) {
    var message = String((error && error.message) || "알 수 없는 오류");
    if (message === "rate_limited") return "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.";
    if (message === "missing_credentials" || message === "unauthorized") {
      return "로그인이 필요해요.";
    }
    if (message.indexOf("Failed to fetch") >= 0 || message.indexOf("NetworkError") >= 0) {
      return "릴레이 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    }
    return message;
  }

  function handleError(error) {
    if (error && error.message === "unauthorized") return;
    toast(friendlyError(error));
  }

  /* --------------------------------------------------------------- api */
  function api(path, options) {
    options = options || {};
    if (state.preview) {
      return Promise.reject(new Error("미리보기 모드에서는 전송할 수 없어요."));
    }
    if (!RELAY_URL) {
      return Promise.reject(new Error("config.js에 RELAY_URL이 없어요."));
    }
    var headers = { "Content-Type": "application/json" };
    if (state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }
    var init = { method: options.method || "GET", headers: headers, cache: "no-store" };
    if (options.body) init.body = JSON.stringify(options.body);

    return fetch(RELAY_URL + path, init).then(function (response) {
      if (response.status === 401) {
        logout("세션이 만료됐어요. 다시 로그인해 주세요.");
        throw new Error("unauthorized");
      }
      return response
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!response.ok) {
            var detail = data && data.detail ? String(data.detail) : "HTTP " + response.status;
            throw new Error(detail);
          }
          return data;
        });
    });
  }

  /* ------------------------------------------------------------- 로그인 */
  function configReady() {
    return (
      !!RELAY_URL &&
      RELAY_URL.indexOf("YOUR-") === -1 &&
      !!GOOGLE_CLIENT_ID &&
      GOOGLE_CLIENT_ID.indexOf("YOUR_") !== 0
    );
  }

  var googleTries = 0;
  function loginError(message) {
    var node = $("login-error");
    node.textContent = message;
    node.hidden = false;
  }

  function initGoogleButton() {
    var slot = $("gsi-button");
    if (!configReady()) {
      loginError("설정이 필요해요. js/config.js에 GOOGLE_CLIENT_ID와 RELAY_URL을 넣어 주세요.");
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      if (googleTries < 60) {
        googleTries += 1;
        window.setTimeout(initGoogleButton, 250);
      } else {
        loginError("구글 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.");
      }
      return;
    }
    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    slot.innerHTML = "";
    window.google.accounts.id.renderButton(slot, {
      type: "standard",
      theme: "filled_blue",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "ko",
      width: 280
    });
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      showLogin("구글 로그인 응답을 받지 못했어요. 다시 시도해 주세요.");
      return;
    }
    fetch(RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential })
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok) {
              var detail = data && data.detail ? String(data.detail) : "HTTP " + res.status;
              if (detail === "email_not_allowed") {
                throw new Error("이 계정은 허용 목록에 없어요. ALLOWED_EMAILS를 확인해 주세요.");
              }
              if (detail === "no_allowed_emails_configured") {
                throw new Error("릴레이에 ALLOWED_EMAILS가 설정되지 않았어요.");
              }
              throw new Error(detail);
            }
            return data;
          });
      })
      .then(function (data) {
        state.session = {
          token: data.token,
          email: data.email,
          expiresAt: data.expires_at
        };
        store.set(KEYS.session, JSON.stringify(state.session));
        showApp();
      })
      .catch(function (error) {
        showLogin(friendlyError(error));
      });
  }

  function showLogin(message) {
    stopPolling();
    $("app-view").hidden = true;
    $("login-view").hidden = false;
    var errorNode = $("login-error");
    if (message) {
      errorNode.textContent = message;
      errorNode.hidden = false;
    } else {
      errorNode.hidden = true;
    }
    initGoogleButton();
  }

  function logout(message) {
    state.session = null;
    state.feed = [];
    state.officeReplies = [];
    state.clearedIds = {};
    state.undoStack = [];
    store.remove(KEYS.session);
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* ignore */
      }
    }
    showLogin(message || "");
  }

  function showApp() {
    $("login-view").hidden = true;
    $("app-view").hidden = false;
    $("user-email").textContent = state.session ? state.session.email : "";
    syncHeaderHeight();
    setMode(state.mode, true);
    setTurns(state.turns, true);
    switchTab(state.tab, true);
  }

  /* --------------------------------------------------------------- 탭 */
  function switchTab(name, initial) {
    state.tab = name;
    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i += 1) {
      var isActive = tabs[i].getAttribute("data-tab") === name;
      tabs[i].classList.toggle("is-active", isActive);
      tabs[i].setAttribute("aria-selected", isActive ? "true" : "false");
    }
    $("tab-office").hidden = name !== "office";
    $("tab-room").hidden = name !== "room";
    // 탭을 바꾸면 문서 스크롤을 맨 위로 돌린다(방 탭은 아래 렌더 후 맨 아래로 내려간다)
    if (!initial) window.scrollTo(0, 0);
    startPolling(name);
    if (name === "office") {
      loadOfficeReplies();
    } else if (state.preview) {
      renderFeed(true);
    } else {
      pollFeed(true);
    }
    syncHeaderHeight();
  }

  function startPolling(tab) {
    stopPolling();
    if (state.preview) return;
    if (tab === "office") {
      state.timers.office = window.setInterval(pollOffice, POLL_MS.office);
    } else {
      state.timers.room = window.setInterval(function () {
        pollFeed(false);
      }, POLL_MS.room);
    }
  }

  function stopPolling() {
    Object.keys(state.timers).forEach(function (key) {
      window.clearInterval(state.timers[key]);
    });
    state.timers = {};
  }

  /* ---------------------------------------------------- 비서실 지시 탭 */
  function loadOfficeReplies() {
    if (state.preview) {
      renderOfficeReplies();
      return Promise.resolve();
    }
    return api("/api/muse-chat/replies?limit=30")
      .then(function (data) {
        mergeOfficeReplies(onlyOfficeReplies(data.items));
      })
      .catch(handleError);
  }

  function pollOffice() {
    if (state.preview) return;
    return api("/api/muse-chat/replies?unacked=true&limit=20")
      .then(function (data) {
        var items = onlyOfficeReplies(data.items);
        if (!items.length) return null;
        mergeOfficeReplies(items);
        return api("/api/muse-chat/ack", { method: "POST", body: { ids: idsOf(items) } });
      })
      .catch(handleError);
  }

  // 자동 회의 답변은 채팅방에서 이어 보므로 '받은 답변' 목록에는 담지 않는다.
  function onlyOfficeReplies(items) {
    return (items || []).filter(function (item) {
      return !item.meeting_id;
    });
  }

  function idsOf(items) {
    return items.map(function (item) {
      return item.id;
    });
  }

  function mergeOfficeReplies(items) {
    var known = {};
    state.officeReplies.forEach(function (item) {
      known[item.id] = true;
    });
    var unacked = [];
    items.forEach(function (item) {
      if (!known[item.id]) {
        state.officeReplies.push(item);
        if (!item.acked) unacked.push(item);
      }
    });
    state.officeReplies.sort(function (a, b) {
      return String(a.replied_at || a.created_at).localeCompare(
        String(b.replied_at || b.created_at)
      );
    });
    renderOfficeReplies();
    if (unacked.length && !state.preview) {
      api("/api/muse-chat/ack", { method: "POST", body: { ids: idsOf(unacked) } }).catch(
        function () {}
      );
    }
  }

  function renderOfficeReplies() {
    var host = $("office-replies");
    host.innerHTML = "";
    if (!state.officeReplies.length) {
      host.appendChild(el("p", "empty-state", "답변이 도착하면 여기에 쌓여요."));
      return;
    }
    state.officeReplies
      .slice()
      .reverse()
      .forEach(function (item) {
        host.appendChild(replyCard(item));
      });
  }

  function replyCard(item) {
    var isPickle = item.source === "pickle";
    var card = el("article", "reply-card" + (isPickle ? " is-pickle" : ""));
    var head = el("div", "reply-card-head");
    head.appendChild(el("span", "who", isPickle ? "피클AI" : "메타 뮤즈"));
    if (item.meeting_id) {
      var turn = item.turn_index || 1;
      var max = item.max_turns || 1;
      head.appendChild(el("span", "meeting-chip", "회의 " + turn + "/" + max));
    }
    head.appendChild(el("span", "when", timeLabel(item.replied_at)));
    card.appendChild(head);
    card.appendChild(el("div", "reply-card-body", item.reply || ""));
    return card;
  }

  function sendOffice() {
    var input = $("office-message");
    var message = input.value.trim();
    if (!message) {
      toast("질문을 입력해 주세요.");
      return;
    }
    if (state.busy) return;
    var button = $("office-send");
    state.busy = true;
    button.disabled = true;
    $("office-status").textContent = "보내는 중...";

    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: message,
        source: $("office-target").value,
        meeting_turns: 1
      }
    })
      .then(function (data) {
        input.value = "";
        var target = data && data.item && data.item.source === "pickle" ? "피클AI" : "메타 뮤즈";
        $("office-status").textContent = target + "에게 보냈어요. 답변을 기다리는 중...";
        toast("질문을 보냈어요.");
        return pollOffice();
      })
      .catch(handleError)
      .then(function () {
        state.busy = false;
        button.disabled = false;
      });
  }

  /* -------------------------------------------------- 에이전트 채팅방 탭 */
  function pollFeed(force) {
    if (state.preview) return Promise.resolve();
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.feed = data.items || [];
        renderFeed(force);
      })
      .catch(handleError);
  }

  function messageBody(item) {
    if (item.meeting_id && item.instruction) return item.instruction;
    var text = String(item.message || "");
    var request = text.match(/(?:^|\n)요청:\s*([\s\S]*?)(?:\n\n|$)/);
    if (request) return request[1].trim();
    var header = text.match(/^\[자동 회의 \d+\/\d+\] 주제:\s*(.+)$/m);
    if (header) return text.replace(header[0], "").trim();
    return text;
  }

  function renderFeed(force) {
    var host = $("chat-feed");
    var stick = isNearBottom();
    var visible = state.feed.filter(function (item) {
      return !state.clearedIds[item.id];
    });

    host.innerHTML = "";
    if (!visible.length) {
      var empty = el("div", "empty-state room-empty");
      empty.appendChild(el("p", "", "아직 대화가 없어요."));
      empty.appendChild(el("p", "muted", "아래에서 1회 질문을 보내거나 자동 회의를 켜 보세요."));
      host.appendChild(empty);
      updateRoomStatus(0);
      return;
    }

    var pending = 0;
    visible.forEach(function (item) {
      var isMeeting = !!item.meeting_id;
      var turn = item.turn_index || 1;
      var max = item.max_turns || 1;
      var source = item.source || "web";

      if (isMeeting && turn > 1) {
        host.appendChild(relayBadge(turn, max, source));
      } else {
        host.appendChild(mineBubble(item, isMeeting, turn, max));
      }

      if (item.status === "done" && item.reply) {
        host.appendChild(agentBubble(item, isMeeting, turn, max, source));
      } else if (item.status === "pending") {
        pending += 1;
      }
    });

    updateRoomStatus(pending);
    if (force || stick) scrollRoomToBottom();
  }

  /* 문서 전체 스크롤 구조에서는 페이지를 맨 아래로 내려야 마지막 말풍선이 보인다.
     (입력창이 sticky bottom이라 문서 끝 = 마지막 말풍선 바로 아래) */
  function scrollRoomToBottom() {
    if (state.tab !== "room") return;
    var doc = document.documentElement;
    var top = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var y = top - window.innerHeight;
    if (y <= 0) return;
    window.scrollTo(0, y);
  }

  function isNearBottom() {
    if (state.tab !== "room") return true;
    var doc = document.documentElement;
    var y = window.pageYOffset || doc.scrollTop || 0;
    var total = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    return total - y - window.innerHeight < 160;
  }

  /* sticky 탭이 헤더 바로 밑에 붙도록 헤더 실제 높이를 CSS 변수로 넘긴다 */
  function syncHeaderHeight() {
    var header = document.querySelector(".app-header");
    if (!$("app-view") || $("app-view").hidden || !header) return;
    document.documentElement.style.setProperty("--header-h", header.offsetHeight + "px");
  }

  function mineBubble(item, isMeeting, turn, max) {
    var row = el("div", "msg-row right");
    var wrap = el("div", "bubble-wrap");

    var nameRow = el("div", "name-row is-right");
    nameRow.appendChild(el("span", "when", timeLabel(item.created_at) + " · 나"));
    wrap.appendChild(nameRow);

    var bubble = el("div", "bubble mine");
    if (isMeeting) bubble.appendChild(el("span", "turn-badge", "회의 " + turn + "/" + max));
    if (isMeeting && item.topic) {
      bubble.appendChild(el("span", "bubble-topic", "📌 " + item.topic));
    }
    var body = el("span", "bubble-text");
    body.textContent = messageBody(item);
    bubble.appendChild(body);

    wrap.appendChild(bubble);
    row.appendChild(wrap);
    return row;
  }

  function agentBubble(item, isMeeting, turn, max, source) {
    var kind = source === "pickle" ? "pickle" : "muse";
    var row = el("div", "msg-row left");
    row.appendChild(el("div", "avatar " + kind, AVATARS[kind]));

    var wrap = el("div", "bubble-wrap");
    var nameRow = el("div", "name-row");
    nameRow.appendChild(el("span", "", NAMES[kind]));
    if (isMeeting) nameRow.appendChild(el("span", "turn-badge", "회의 " + turn + "/" + max));
    nameRow.appendChild(el("span", "when", timeLabel(item.replied_at)));
    wrap.appendChild(nameRow);

    var bubble = el("div", "bubble " + kind);
    bubble.textContent = item.reply;
    wrap.appendChild(bubble);

    row.appendChild(wrap);
    return row;
  }

  function relayBadge(turn, max, source) {
    var who = source === "pickle" ? "피클AI" : "메타 뮤즈";
    return el("div", "relay-badge", "🤝 회의 " + turn + "/" + max + " · " + who + "에게 전달 중");
  }

  function updateRoomStatus(pending) {
    var node = $("room-status");
    node.textContent = pending > 0 ? "다음 답변을 기다려요" : "대기 중인 지시가 없어요.";
  }

  function sendRoom() {
    var input = $("room-message");
    var message = input.value.trim();
    if (!message) {
      toast("메시지를 입력해 주세요.");
      return;
    }
    if (state.busy) return;
    var button = $("room-send");
    var meeting = state.mode === "meeting";
    state.busy = true;
    button.disabled = true;

    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: message,
        source: "web",
        meeting_turns: meeting ? state.turns : 1
      }
    })
      .then(function () {
        input.value = "";
        resizeComposer();
        toast(meeting ? "자동 회의를 시작했어요 (" + state.turns + "턴)" : "질문을 보냈어요.");
        return pollFeed(true);
      })
      .catch(handleError)
      .then(function () {
        state.busy = false;
        button.disabled = false;
      });
  }

  function setMode(mode, silent) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    if (!silent) store.set(KEYS.mode, state.mode);
    $("mode-single").classList.toggle("is-active", state.mode === "single");
    $("mode-meeting").classList.toggle("is-active", state.mode === "meeting");
    $("turn-pills").hidden = state.mode !== "meeting";
    $("meeting-guide").hidden = state.mode !== "meeting";
    var composer = document.querySelector(".composer");
    if (composer) composer.classList.toggle("is-meeting", state.mode === "meeting");
    updateComposerTexts();
  }

  function setTurns(turns, silent) {
    state.turns = pickTurns(turns);
    if (!silent) store.set(KEYS.turns, String(state.turns));
    var pills = document.querySelectorAll(".pill");
    for (var i = 0; i < pills.length; i += 1) {
      pills[i].classList.toggle(
        "is-active",
        Number(pills[i].getAttribute("data-turns")) === state.turns
      );
    }
    updateComposerTexts();
  }

  function updateComposerTexts() {
    var input = $("room-message");
    if (state.mode === "meeting") {
      input.placeholder = "자동 회의(" + state.turns + "턴)로 보낼 지시를 입력하세요";
      $("meeting-guide").textContent =
        state.turns +
        "턴 회의 · 메타 뮤즈 → 피클AI 순서로 번갈아 답하고 마지막 턴 뒤에 끝나요.";
    } else {
      input.placeholder = "메타 뮤즈에게 1회 질문을 보내요";
    }
  }

  function tidy() {
    var visibleIds = state.feed
      .filter(function (item) {
        return !state.clearedIds[item.id];
      })
      .map(function (item) {
        return item.id;
      });
    if (!visibleIds.length) {
      toast("정리할 대화가 없어요.");
      return;
    }
    visibleIds.forEach(function (id) {
      state.clearedIds[id] = true;
    });
    state.undoStack.push(visibleIds);
    $("undo-btn").disabled = false;
    renderFeed(false);
    toast("화면에서만 정리했어요. '되돌리기'로 복구할 수 있어요.");
  }

  function undo() {
    var batch = state.undoStack.pop();
    if (!batch) return;
    batch.forEach(function (id) {
      delete state.clearedIds[id];
    });
    $("undo-btn").disabled = state.undoStack.length === 0;
    renderFeed(false);
    toast("방금 정리한 대화를 되돌렸어요.");
  }

  function resizeComposer() {
    var input = $("room-message");
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 140) + "px";
  }

  /* -------------------------------------------------------------- 미리보기 */
  var SAMPLE_FEED = [
    {
      id: "mtg1-t1",
      message:
        "[자동 회의 1/4] 주제: 12월 신제품 공개 캠페인\n\n요청: 12월 신제품 공개 캠페인 방향을 잡아줘",
      instruction: "12월 신제품 공개 캠페인 방향을 잡아줘",
      source: "agent-room",
      status: "done",
      reply:
        "핵심 타깃을 '첫 구매자'로 좁히고, 무료 체험 2주 + 후기 리워드 조합을 제안합니다. 예산은 인플루언서 40%, 검색 광고 30%, 콘텐츠 30%로 나누면 좋겠습니다.",
      created_at: "2026-12-11T09:10:00.000Z",
      replied_at: "2026-12-11T09:10:42.000Z",
      acked: true,
      meeting_id: "mtg1",
      topic: "12월 신제품 공개 캠페인",
      turn_index: 1,
      max_turns: 4,
      turns_left: 3
    },
    {
      id: "mtg1-t2",
      message: "[자동 회의 2/4] 주제: 12월 신제품 공개 캠페인",
      instruction: "12월 신제품 공개 캠페인 방향을 잡아줘",
      source: "pickle",
      status: "done",
      reply:
        "실행 관점에서 보면 2주 체험은 배송·회수 비용이 큽니다. 체험단 30명으로 시작하고, 후기 리워드는 5,000원 쿠폰으로 제한하는 편이 안전합니다.",
      created_at: "2026-12-11T09:11:10.000Z",
      replied_at: "2026-12-11T09:11:55.000Z",
      acked: true,
      meeting_id: "mtg1",
      topic: "12월 신제품 공개 캠페인",
      turn_index: 2,
      max_turns: 4,
      turns_left: 2
    },
    {
      id: "mtg1-t3",
      message: "[자동 회의 3/4] 주제: 12월 신제품 공개 캠페인",
      instruction: "12월 신제품 공개 캠페인 방향을 잡아줘",
      source: "agent-room",
      status: "done",
      reply:
        "비용 지적을 반영해 '체험단 30명 + 후기 쿠폰 5,000원'으로 수정합니다. 대신 공개 첫 주에 라이브 1회를 넣어 도달을 보완하면 예산 안에서 효과를 지킬 수 있습니다.",
      created_at: "2026-12-11T09:12:20.000Z",
      replied_at: "2026-12-11T09:13:02.000Z",
      acked: true,
      meeting_id: "mtg1",
      topic: "12월 신제품 공개 캠페인",
      turn_index: 3,
      max_turns: 4,
      turns_left: 1
    },
    {
      id: "mtg1-t4",
      message: "[자동 회의 4/4] 주제: 12월 신제품 공개 캠페인",
      instruction: "12월 신제품 공개 캠페인 방향을 잡아줘",
      source: "pickle",
      status: "pending",
      reply: null,
      created_at: "2026-12-11T09:13:20.000Z",
      replied_at: null,
      acked: false,
      meeting_id: "mtg1",
      topic: "12월 신제품 공개 캠페인",
      turn_index: 4,
      max_turns: 4,
      turns_left: 0
    }
  ];

  var SAMPLE_REPLIES = [
    {
      id: "q1",
      message: "이번 주 신제품 공개 문구 3개만 뽑아줘",
      source: "web",
      status: "done",
      reply:
        "1) 겨울에 가장 먼저 손이 가는 것\n2) 12월의 시작은 가볍게\n3) 한 번 써보면 이유를 알게 됩니다",
      created_at: "2026-12-11T08:40:00.000Z",
      replied_at: "2026-12-11T08:41:05.000Z",
      acked: true,
      meeting_id: null,
      topic: null,
      turn_index: 1,
      max_turns: 1,
      turns_left: 0
    }
  ];

  function showPreview() {
    state.preview = true;
    state.session = { token: "preview", email: "preview@example.com" };
    state.feed = SAMPLE_FEED.slice();
    state.officeReplies = SAMPLE_REPLIES.slice();
    showApp();
    renderFeed(true);
    renderOfficeReplies();
    toast("미리보기 모드예요. 실제 전송은 되지 않아요.");
  }

  /* --------------------------------------------------------------- wiring */
  function wire() {
    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener("click", function (event) {
        switchTab(event.currentTarget.getAttribute("data-tab"));
      });
    }

    $("logout-btn").addEventListener("click", function () {
      logout("");
    });

    $("office-send").addEventListener("click", sendOffice);
    $("office-message").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendOffice();
      }
    });

    $("mode-single").addEventListener("click", function () {
      setMode("single");
    });
    $("mode-meeting").addEventListener("click", function () {
      setMode("meeting");
    });

    var pills = document.querySelectorAll(".pill");
    for (var p = 0; p < pills.length; p += 1) {
      pills[p].addEventListener("click", function (event) {
        setTurns(event.currentTarget.getAttribute("data-turns"));
      });
    }

    $("room-send").addEventListener("click", sendRoom);
    $("room-message").addEventListener("input", resizeComposer);
    $("room-message").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendRoom();
      }
    });

    $("tidy-btn").addEventListener("click", tidy);
    $("undo-btn").addEventListener("click", undo);

    window.addEventListener("resize", syncHeaderHeight);
    window.addEventListener("orientationchange", syncHeaderHeight);
    window.addEventListener("load", syncHeaderHeight);

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        stopPolling();
      } else if (state.session && !state.preview) {
        startPolling(state.tab);
        if (state.tab === "room") pollFeed(false);
        else loadOfficeReplies();
      }
    });
  }

  function boot() {
    wire();
    var params = new URLSearchParams(window.location.search);
    if (params.get("preview") === "1") {
      showPreview();
      return;
    }
    if (state.session) {
      showApp();
    } else {
      showLogin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  /* 디버깅용(선택): 콘솔에서 레이아웃 확인 */
  window.AIOffice = {
    preview: showPreview,
    renderFeed: renderFeed,
    state: state
  };
})();
