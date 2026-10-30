/**
 * WebSocket link to the PPTimer add-in (Node 22's built-in WebSocket, no dependencies).
 * The add-in pushes {type:"state"} on every change plus a 5 s heartbeat (an unchanged state).
 * Once a heartbeat has been seen, 12 s without data means the link is dead and it is re-opened.
 * Until then there is no watchdog, so an add-in without a heartbeat is never dropped while idle.
 */
export class TimerConnection {
	constructor({ host, port, token, onStatus, onMessage, log }) {
		this.url = `ws://${host}:${port}/ws` + (token ? `?token=${encodeURIComponent(token)}` : '')
		this.onStatus = onStatus
		this.onMessage = onMessage
		this.log = log
		this.ws = null
		this.closed = false
		this.retryTimer = null
		this.connectTimer = null
		this.watchdog = null
		this.lastMessageAt = 0
		this.heartbeatSeen = false
		this.lastStateKey = null
	}

	open() {
		if (this.closed) return
		let ws
		try {
			ws = new WebSocket(this.url)
		} catch (e) {
			this.onStatus('error', e.message)
			this.scheduleReconnect()
			return
		}
		this.ws = ws

		// Tears this socket down and schedules a retry, exactly once per socket.
		const fail = (reason) => {
			if (this.ws !== ws) return
			this.ws = null
			clearTimeout(this.connectTimer)
			clearInterval(this.watchdog)
			try {
				ws.close()
			} catch {
				// already closing
			}
			if (this.closed) return
			this.onStatus('disconnected', reason)
			this.scheduleReconnect()
		}

		// An unreachable host can leave the TCP connect hanging for a minute or more.
		clearTimeout(this.connectTimer)
		this.connectTimer = setTimeout(() => fail('connect timeout'), 5000)

		const armWatchdog = () => {
			clearInterval(this.watchdog)
			this.watchdog = setInterval(() => {
				if (Date.now() - this.lastMessageAt > 12000) {
					this.log('warn', 'No data from PPTimer for 12 s, reconnecting')
					fail('heartbeat timeout')
				}
			}, 3000)
		}

		ws.addEventListener('open', () => {
			if (this.ws !== ws) return
			clearTimeout(this.connectTimer)
			this.lastMessageAt = Date.now()
			this.lastStateKey = null
			this.onStatus('ok')
			// Known to send heartbeats from an earlier connection.
			if (this.heartbeatSeen) armWatchdog()
		})

		ws.addEventListener('message', (event) => {
			if (this.ws !== ws) return
			this.lastMessageAt = Date.now()
			let msg
			try {
				msg = JSON.parse(event.data)
			} catch {
				return
			}
			if (!msg || typeof msg !== 'object') return
			if (msg.type === 'state' && !this.heartbeatSeen) {
				// The add-in only repeats an unchanged state as its heartbeat.
				const key = stateKey(msg)
				if (key === this.lastStateKey) {
					this.heartbeatSeen = true
					armWatchdog()
				}
				this.lastStateKey = key
			}
			try {
				this.onMessage(msg)
			} catch (e) {
				this.log('error', `Failed to handle PPTimer message: ${e?.message ?? e}`)
			}
		})

		ws.addEventListener('close', (event) => fail(event.reason || `connection closed (${event.code})`))
		// Node's WebSocket fires only 'error' (no 'close') when the connection is refused.
		ws.addEventListener('error', (event) => fail(event.message || 'connection error'))
	}

	scheduleReconnect() {
		clearTimeout(this.retryTimer)
		if (this.closed) return
		this.retryTimer = setTimeout(() => this.open(), 2000)
	}

	/** @returns {boolean} whether the message was sent */
	send(message) {
		if (this.ws?.readyState !== WebSocket.OPEN) return false
		this.ws.send(JSON.stringify(message))
		return true
	}

	close() {
		this.closed = true
		clearTimeout(this.connectTimer)
		clearTimeout(this.retryTimer)
		clearInterval(this.watchdog)
		const ws = this.ws
		this.ws = null
		try {
			ws?.close()
		} catch {
			// already closing
		}
	}
}

/** The fields the add-in compares to decide whether a state is new (its ChangeKey). */
function stateKey(state) {
	const {
		display,
		phase,
		running,
		visible,
		presenterView,
		presenterWidth,
		presenterHeight,
		durationMs,
		speedPercent,
		layout,
		target,
	} = state
	return JSON.stringify([
		display,
		phase,
		running,
		visible,
		presenterView,
		presenterWidth,
		presenterHeight,
		durationMs,
		speedPercent,
		layout,
		target,
	])
}
