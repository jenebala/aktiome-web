/*
 * oled_sim.js - AktIOme Controller front panel emulator (128x64 OLED, 3 buttons, 6 status LEDs, 3 RGB ambient LEDs).
 *
 * A port of the Core (STM32) firmware UI: ui_oled.c (pages, menu, overlays, saver), ui_boot.c (boot animation +
 * check list), ui_buttons.c (debounce / long / repeat), ui_status.c (LED patterns), sys_err.c (error latch / ack),
 * ui_font5x7.c + OLED_Fonst.c (Segoe_UI_Eng_12 subset). Coordinates and strings follow the firmware 1:1.
 * Demo data only (unit 0, ID 7E41A2, 192.168.1.50 ...).
 *
 * Source of truth: munka/oled/oled_sim.js. munka/box3d/oled/oled_sim.js is a build copy (shots_oled.py refreshes it).
 *
 * API (global AktOled):
 *   AktOled.mount(el, opts)          -> instance { inject(name), clear(name), reset(), destroy(), sim }
 *   AktOled.still(canvasOrNull, spec) -> canvas of a frozen state (spec = name or { name, scale, tex, time, date, wday })
 *   AktOled.stillHex(spec)           -> framebuffer as hex (64 rows x 32 hex digits, bit = pixel, MSB = left)
 *   AktOled.STILLS                   -> list of still names
 * No dependencies.
 */
(function (root) {
'use strict';

var W = 128, H = 64;

/* ------------------------------------------------------------------ fonts --- */

/* Font_5x7 (ui_font5x7.c): 5 column bytes per glyph (bit0 = top row), 6 px advance (6th column empty),
 * 0x20..0x7E, '~' drawn as a right arrow. */
var F5 = (function () {
	var src = [
		'0000000000 00005F0000 0007000700 147F147F14', '242A7F2A12 2313086462 3649552250 0005030000',
		'001C224100 0041221C00 082A1C2A08 08083E0808', '0050300000 0808080808 0060600000 2010080402',
		'3E5149453E 00427F4000 4261514946 2141454B31', '1814127F10 2745454539 3C4A494930 0171090503',
		'3649494936 064949291E 0036360000 0056360000', '0814224100 1414141414 0041221408 0201510906',
		'324979413E 7E1111117E 7F49494936 3E41414122', '7F4141221C 7F49494941 7F09090901 3E4149497A',
		'7F0808087F 00417F4100 2040413F01 7F08142241', '7F40404040 7F020C027F 7F0408107F 3E4141413E',
		'7F09090906 3E4151215E 7F09192946 4649494931', '01017F0101 3F4040403F 1F2040201F 3F4038403F',
		'6314081463 0708700807 6151494543 007F414100', '0204081020 0041417F00 0402010204 4040404040',
		'0001020400 2054545478 7F48444438 3844444420', '384444487F 3854545418 087E090102 085454543C',
		'7F08040478 00447D4000 2040443D00 7F10284400', '00417F4000 7C04180478 7C08040478 3844444438',
		'7C14141408 081414187C 7C08040408 4854545420', '043F444020 3C4040207C 1C2040201C 3C4030403C',
		'4428102844 0C5050503C 4464544C44 0008364100', '00007F0000 0041360800 08082A1C08'
	].join('').replace(/ /g, '');
	var a = new Uint8Array(src.length / 2);
	for (var i = 0; i < a.length; i++) a[i] = parseInt(src.substr(i * 2, 2), 16);
	return a;
})();

/* Segoe_UI_Eng_12 (OLED_Fonst.c), only the glyphs the UI uses ("123 456", "Unit n"): advance + 2 bytes / column
 * (low byte = rows 0..7, high byte = rows 8..15), 16 px high. */
var SEG = (function () {
	var g = {
		' ': '00000000000000000000000000000000',
		'0': '0000F80304040208020802080404F803', '1': '000008000C000400FE0F',
		'2': '0000040E020B0209820846083C08',     '3': '0000040C420842084208A6049C07',
		'4': '0001C0016001300108010601FE0F0001', '5': '00003E0C22082208220842048003',
		'6': '0000F0034C042408220822086204C003', '7': '000002000200020C820372000E000600',
		'8': '00009C07A60C420842084208A60C9C07', '9': '00003800440882088208820C4406F801',
		'U': '0000FE030004000800080008000800080004FE03',
		'n': '0000F00F20001000100010002000C00F', 'i': '0000F30F', 't': '00001000FC0710081008'
	};
	var o = {};
	Object.keys(g).forEach(function (k) {
		var s = g[k], b = [];
		for (var i = 0; i < s.length; i += 2) b.push(parseInt(s.substr(i, 2), 16));
		o[k] = { w: b.length / 2, b: b };
	});
	return o;
})();

/* --------------------------------------------------------------- constants --- */

var BTN_UP = 0, BTN_DOWN = 1, BTN_ENTER = 2;
var EV_SHORT = 1, EV_LONG = 2, EV_REPEAT = 3;
var DEBOUNCE_MS = 30, LONG_MS = 600, REPEAT_MS = 150;		// ui_buttons.h
var STEP_MS = 10;											// button poll period

var CONTENT_R = 117, HEADER_W = 119, NAV_X = 123;
function ROW_Y(r) { return 13 + r * 9; }
var UNITS_PER_PAGE = 4;
var OLED_REDRAW_MS = 300, SAVER_FRAME_MS = 500, SAVER_MOVE_MS = 8000, SAVER_CLOCK_W = 56, SAVER_CLOCK_H = 26;
var SUN_RX = 50, SUN_RY = 38, SUN_W = 115, SUN_H = 56;			// saver: the path of the sun (dev142)
var RESTART_DELAY_MS = 300, FACTORY_HOLD_MS = 5000, FACTORY_RESET_MS = 1500;

/* P_NET .. P_RESTARTS = pages of the Status group, same order as the menu items M_NET .. (ui_oled.c, dev141) */
var P_HOME = 0, P_IO = 1, P_ERRORS = 2, P_NET = 3, P_MQTT = 4, P_STORAGE = 5, P_BUSES = 6, P_UNITS = 7, P_SYSTEM = 8,
	P_CHIP = 9, P_RESTARTS = 10, P_RIO = 11;

var MENU = ['Devices', 'Sensors', 'Sensor scan', 'Meters', 'Batteries', 'ExtiO DIP', 'Ambient LED', 'Unit ID', 'House mode',
	'Network', 'MQTT', 'Storage', 'Buses', 'Units', 'System', 'Chip', 'Restarts', 'Factory reset', 'WiFi setup', 'Restart'];
var M_DEV = 0, M_SENS = 1, M_SCAN = 2, M_MTR = 3, M_BMS = 4, M_DIP = 5, M_AMB = 6, M_UNIT = 7, M_HOUSE = 8, M_NET = 9,
	M_UNITS = 13, M_CHIP = 15, M_RESTARTS = 16, M_FAC = 17, M_WIFI = 18, M_RESTART = 19, MENU_ROWS = 5;
var GRPS = [['House', [M_HOUSE, M_AMB]], ['Devices', [M_DEV, M_SENS, M_MTR, M_BMS]],
	['Status', [9, 10, 11, 12, M_UNITS, 14, M_CHIP, M_RESTARTS]], ['Setup', [M_SCAN, M_DIP, M_UNIT, M_WIFI, M_FAC, M_RESTART]]];

/* 11 x 11 icons, one number per row, bit0 = left */
var IC_GRP = [
	[0x020, 0x050, 0x088, 0x104, 0x202, 0x505, 0x174, 0x154, 0x154, 0x1FC, 0x000],
	[0x0F8, 0x104, 0x104, 0x104, 0x104, 0x088, 0x050, 0x070, 0x000, 0x070, 0x000],
	[0x000, 0x600, 0x600, 0x6C0, 0x6C0, 0x6D8, 0x6D8, 0x6DB, 0x6DB, 0x6DB, 0x000],
	[0x020, 0x174, 0x0F8, 0x18C, 0x306, 0x707, 0x306, 0x18C, 0x0F8, 0x174, 0x020]];
var SIN_Q = [0, 13, 25, 38, 50, 62, 74, 86, 98, 109, 121, 132, 142, 152, 162, 172, 181, 190, 198, 206, 213, 220, 226, 231, 237, 241,
	245, 248, 251, 253, 255, 256, 256];

var PRESETS = [['Default', 0, 100, 100], ['White', 255, 255, 255], ['Warm', 255, 160, 60], ['Red', 255, 0, 0],
	['Orange', 255, 90, 0], ['Yellow', 255, 200, 0], ['Green', 0, 255, 0], ['Cyan', 0, 255, 255], ['Blue', 0, 0, 255],
	['Purple', 140, 0, 255], ['Pink', 255, 0, 120], ['Off', 0, 0, 0]];
var WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
var NA = 'n/a';
var SEG7 = [0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F, 0x40];

/* boot logo (ui_boot.c logo_seg): q, x0, y0, cx, cy, x1, y1 in 200-unit logo coordinates */
var LOGO = [
	[0, 46, 14, 0, 0, 154, 14], [1, 154, 14, 186, 14, 186, 46], [0, 186, 46, 0, 0, 186, 154], [1, 186, 154, 186, 186, 154, 186],
	[0, 154, 186, 0, 0, 46, 186], [1, 46, 186, 14, 186, 14, 154], [0, 14, 154, 0, 0, 14, 46], [1, 14, 46, 14, 14, 46, 14],
	[0, 44, 100, 0, 0, 100, 64], [0, 100, 64, 0, 0, 156, 100],
	[0, 132, 82, 0, 0, 132, 68], [0, 132, 68, 0, 0, 142, 68], [0, 142, 68, 0, 0, 142, 88],
	[0, 68, 120, 0, 0, 72, 88], [0, 72, 88, 0, 0, 90, 101], [1, 90, 101, 100, 98, 110, 101],
	[0, 110, 101, 0, 0, 128, 88], [0, 128, 88, 0, 0, 132, 120],
	[1, 132, 120, 132, 152, 100, 154], [1, 100, 154, 68, 152, 68, 120],
	[0, 96, 127, 0, 0, 104, 127], [0, 104, 127, 0, 0, 100, 131], [0, 100, 131, 0, 0, 96, 127],
	[1, 92, 134, 96, 138, 100, 134], [1, 100, 134, 104, 138, 108, 134],
	[1, 88, 54, 100, 46, 112, 54], [1, 80, 46, 100, 32, 120, 46], [1, 72, 38, 100, 18, 128, 38],
	[1, 82, 118, 88, 111, 94, 118], [1, 106, 118, 112, 111, 118, 118],
	[0, 66, 122, 0, 0, 42, 116], [0, 66, 130, 0, 0, 38, 130], [0, 68, 138, 0, 0, 48, 148],
	[0, 134, 122, 0, 0, 158, 116], [0, 134, 130, 0, 0, 162, 130], [0, 132, 138, 0, 0, 152, 148]
];
var LOGO_NODE = [[38, 115], [34, 130], [44, 150], [162, 115], [166, 130], [156, 150]];
var BIG = [[0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11], [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
	[0x08, 0x08, 0x1C, 0x08, 0x08, 0x09, 0x06], [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
	[0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E], [0x00, 0x00, 0x1A, 0x15, 0x15, 0x15, 0x15],
	[0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E], [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
	[0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E]];

function pad2(n) { return (n < 10 ? '0' : '') + n; }
function fit(s, max) { return s.length <= max ? s : s.substr(0, max - 2) + '..'; }
function ease(x) { return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x); }
function fixed(v, dec) { var h = 0.5 / Math.pow(10, dec); if (v < h && v > -h) v = 0; return v.toFixed(dec); }
function centi(c) { var t = c >= 0 ? Math.floor((c + 5) / 10) : -Math.floor((-c + 5) / 10), a = Math.abs(t); return (t < 0 ? '-' : '') + Math.floor(a / 10) + '.' + (a % 10); }

/* ---------------------------------------------------------------- demo data --- */

function demoData(over) {
	var d = {
		unit: 0, unitAuto: false, id: '7E41A2', host: 'aktiome-7e41a2.local',
		ssid: 'HomeNet', ip: '192.168.1.50', gw: '192.168.1.1', rssi: -58, apSsid: 'AktIOme-7E41A2', apIp: '192.168.4.1',
		mqttServer: 'mqtt.aktiome.hu', mqttPort: 8883, mqttTls: true, mqttUser: '7e41a2', mqttTopic: '7e41a2',
		stmFw: 'v2.0-dev143', espFw: 'v2.0.1', hw: '5.4', sn: '1F3A20C45B9E',
		cfgName: 'Demo house', cfgCap: 'dev', cfgCapPct: 9,
		sdTotal: 15155, sdFree: 15032,					// 14.8 GB FAT32 card
		i2c: [2, 3, 2], cpuT: 385, vdd: 3290, fuseMv: 2, fuseBlownMv: 2350, tempMax: 75, vddMin: 310,
		houses: ['home', 'away', 'night', 'holiday'], house: 0,
		amb: [0, 100, 100],
		units: false, peers: [{ u: 1, fw: '2.0-d143' }, { u: 2, fw: '2.0-d143' }], canKbps: 500,
		wdg: null,										// { kind, task, when, nwdg, ncrash } -> Restarts page
		uptime0: 0,
		devices: [
			{ name: 'Living lamp', type: 'relay', mode: 'toggle', inp: ['M.I1'], out: ['M.R1'], timer: 0, restore: 'last', mqtt: 'living_lamp', longMs: 800, on: 1 },
			{ name: 'Kitchen', type: 'dimmer', mode: 'toggle', inp: ['M.I2'], out: ['M.P1'], minP: 5, maxP: 100, curve: 'perc', dim: 4, fadeMs: 500, onPct: 0, timer: 0, restore: 'last', mqtt: 'kitchen', on: 1, level: 550 },
			{ name: 'Blind 1', type: 'shutter', inp: ['M.I3', 'M.I4'], out: ['M.R3', 'M.R4'], upDs: 180, downDs: 170, mqtt: 'blind_1', deadMs: 500, inMode: 'button', longMs: 800, sdir: 0 },
			{ name: 'Garden', type: 'relay', mode: 'toggle', inp: ['M.I5'], out: ['M.R5'], timer: 1, timeS: 300, restore: 'off', mqtt: 'garden', longMs: 800, on: 0 },
			{ name: 'Heating', type: 'relay', mode: 'follow', inp: [], out: ['M.R6'], timer: 0, restore: 'last', mqtt: 'heating', on: 1 },
			{ name: 'LED strip', type: 'rgb', mode: 'toggle', inp: ['M.I6'], out: ['M.P2', 'M.P3', 'M.P4'], minP: 1, maxP: 100, curve: 'perc', dim: 4, fadeMs: 800, onPct: 0, timer: 0, restore: 'last', mqtt: 'led_strip', color: 1, r: 255, g: 120, b: 40, on: 0, level: 800 },
			{ name: 'Terrace', type: 'relay', mode: 'toggle', inp: ['E0.I1'], out: ['E0.R1'], timer: 0, restore: 'off', mqtt: 'terrace', longMs: 800, on: 0 }
		],
		sensors: [
			{ name: 'Living', rom: '283C7A110B00009D', v: 2140, base: 2140, mqtt: 'living_temp' },
			{ name: 'Bedroom', rom: '2891D4520E00004A', v: 2010, base: 2010, mqtt: 'bedroom_temp' },
			{ name: 'Outdoor', rom: '286E03B70C0000E1', v: 320, base: 320, mqtt: 'outdoor_temp' },
			{ name: 'Boiler', rom: '28C5182F0D000076', v: 4800, base: 4800, mqtt: 'boiler_temp' }
		],
		meters: [
			{ name: 'House', prof: 'sdm630', addr: 1, baud: 9600, mqtt: 'house', main: 6, req: 15230, err: 3,
				vals: [['voltage1', 'V', 1, 231.4], ['voltage2', 'V', 1, 229.8], ['voltage3', 'V', 1, 232.1], ['current1', 'A', 2, 4.12],
					['current2', 'A', 2, 2.87], ['current3', 'A', 2, 3.05], ['power', 'W', 0, 2145], ['import', 'kWh', 2, 12873.42], ['export', 'kWh', 2, 1534.08]] },
			{ name: 'Heat pump', prof: 'sdm120', addr: 2, baud: 9600, mqtt: 'heat_pump', main: 2, req: 15228, err: 1,
				vals: [['voltage', 'V', 1, 230.6], ['current', 'A', 2, 3.41], ['power', 'W', 0, 780], ['pf', '', 2, 0.98],
					['freq', 'Hz', 2, 50.01], ['import', 'kWh', 2, 4210.55], ['export', 'kWh', 2, 0]] }
		],
		bms: [{ name: 'pack1', src: 'RS485', addr: 1, soc: 78, v: 52.8, a: -12.4, cmin: 3.296, cmax: 3.312, delta: 16, tmax: 19, tmin: 17,
			tmos: 24, chg: 1, dsg: 1, alarm: 'ok', capR: 218.4, capF: 280.0, cycles: 112, soh: 98, bal: 0, heat: 0, frames: 48211 }]
	};
	d.sensors.forEach(function (s) { s.state = 'ok'; s.err = ''; s.errors = 0; s.fail = 0; s.off = 0; s.found = 1; });
	if (over) for (var k in over) if (Object.prototype.hasOwnProperty.call(over, k)) d[k] = over[k];
	return d;
}

/* ---------------------------------------------------------------- simulator --- */

function Sim(o) {
	this.o = o = o || {};
	this.saverMs = o.saverMs || 120000;
	this.offMs = o.offMs || 600000;
	this.clearHoldMs = (o.clearHoldMs != null) ? o.clearHoldMs : 30000;		// ERR_CLEAR_HOLD_MS
	this.frozen = !!o.frozen;
	this.jumpOnError = !!o.jumpOnError;		// a new ERROR opens the Errors page from any page (FUNKCIOK.md); else only from saver / off like ui_oled.c
	this.fixedTime = o.fixedTime || null;
	this.fb = new Uint8Array(W * H);
	this.ver = 0;
	this.t = 1000;
	this.rs = (o.seed || 0x2545F491) >>> 0;
	this.resetAll(o.boot !== false);
}
var P = Sim.prototype;

P.rand = function () {				// mulberry32, demo activity only
	var t = (this.rs += 0x6D2B79F5) >>> 0;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

P.resetAll = function (boot) {
	this.d = demoData(this.o.data);
	this.btn = [0, 1, 2].map(function () { return { stable: 0, lastRaw: 0, rawSince: 0, press: 0, rep: 0, longSent: 0 }; });
	this.raw = [0, 0, 0];
	this.q = [];
	this.pend = [];
	this.scen = {};
	this.errs = []; this.errId = 0; this.errSerial = 0;
	this.st = {
		sdMounted: true, sdState: 'ok', ambSaveAt: 0, cfgSrc: 'SD',
		espAlive: true, espDead: false, espMode: 'sta', mqttUp: true, espLastData: this.t, portalBackAt: 0,
		fuseBlown: false, factoryActive: false, factoryAt: 0, factoryN: 0,
		codeSerial: 0, code: '', codeExp: 0, identSerial: 0, identAt: 0, identMs: 0, fwupd: false,
		scanning: 0, scanSerial: 0, pulses: {}, nextEvent: this.t + 5000, nextData: 0, nextSlow: 0
	};
	this.io = [
		{ name: 'M', present: 1, chipOk: 1, lostAt: 0, nIn: 13, nRel: 6, nPwm: 9, inp: 0, rel: 0, pwm: [] },
		{ name: 'E0', present: 1, chipOk: 1, lostAt: 0, nIn: 13, nRel: 9, nPwm: 9, inp: 0, rel: 0, pwm: [] }
	];
	this.resetCause = 'power on'; this.warm = false;
	this.startMcu(boot);
};

/* MCU (re)start: all UI statics reset, uptime from 0, optional boot animation */
P.startMcu = function (boot) {
	this.bootT = this.t;
	this.uptime0 = this.d.uptime0 || 0;
	this.errs = [];								// the active table is rebuilt from the live causes
	this.ui = {
		cur: 0, view: -1, pages: [], count: 0, dirty: 1, scr: 0, lastInput: this.t, menuOn: 0, menuIn: 0, menuGrp: 0, menuSel: 0, soon: -1, lst: -1, lstSel: [0, 0, 0, 0, 0], det: -1, detSub: 0,
		sdet: -1, sdetSub: 0, mdet: -1, mdetSub: 0, bdet: -1, bdetSub: 0,
		ambRow: 0, ambEdit: -1, dipId: 0, restartAt: 0, scanAsked: 0, scanSeen: 0, uidSel: 0, uidConfirm: 0, uidCheck: 0,
		uidCount: 0, uidMsg: null, hmSel: 0, hmMsg: null, facHoldAt: 0, facMsg: null, facDraw: 0, wifiReq: 0,
		codeSeen: this.st.codeSerial, codeHidden: 0, identSeen: this.st.identSerial, identPrev: 0,
		tRedraw: 0, tMove: 0, clockX: 36, clockY: 19, sunX: 6, sunY: 4, sunDx: 1, sunDy: 1, lastErr: this.errSerial, rnd: 0x1234567, displayOn: 1
	};
	this.st.factoryActive = false;
	this.st.scanning = 0;
	this.st.cfgSrc = this.st.sdMounted ? 'SD' : 'FLASH';
	if (!this.st.sdMounted) this.st.sdState = 'default';
	this.ioUpdate();
	if (boot) this.bootStart(); else this.bootFinish();
};

/* ----- scheduling ----- */
P.after = function (ms, fn) { this.pend.push({ at: this.t + ms, fn: fn }); };
P.runPending = function () {
	for (var i = 0; i < this.pend.length; i++)
		if (this.t >= this.pend[i].at) { var p = this.pend.splice(i--, 1)[0]; p.fn.call(this); }
};

/* advance the virtual time in 10 ms steps */
P.run = function (ms) { var end = this.t + ms; while (this.t < end) { this.t += STEP_MS; this.step(); } };
/* jump over a long gap (hidden tab) without stepping every 10 ms */
P.skip = function (ms) { this.t += Math.max(0, ms - STEP_MS); this.t += STEP_MS; this.step(); };

P.step = function () {
	this.buttonsService();
	this.runPending();
	if (!this.frozen) this.dataTick();
	this.ioUpdate();
	this.causes();
	this.errService();
	if (this.st.fwupd) { this.q.length = 0; return; }
	if (this.boot) this.bootService(); else this.oledService();
};

/* ----- buttons (ui_buttons.c) ----- */
P.press = function (id) { this.raw[id] = 1; };
P.release = function (id) { this.raw[id] = 0; };
P.buttonsService = function () {
	var now = this.t;
	for (var i = 0; i < 3; i++) {
		var b = this.btn[i], raw = this.raw[i];
		if (raw !== b.lastRaw) { b.lastRaw = raw; b.rawSince = now; }
		if (raw !== b.stable && now - b.rawSince >= DEBOUNCE_MS) {
			b.stable = raw;
			if (raw) { b.press = now; b.longSent = 0; }
			else if (!b.longSent) this.push(i, EV_SHORT);
		}
		if (b.stable) {
			if (!b.longSent && now - b.press >= LONG_MS) { b.longSent = 1; b.rep = now; this.push(i, EV_LONG); }
			else if (b.longSent && i !== BTN_ENTER && now - b.rep >= REPEAT_MS) { b.rep = now; this.push(i, EV_REPEAT); }
		}
	}
};
P.push = function (id, type) { if (this.q.length < 7) this.q.push({ id: id, type: type }); };
P.rawEnter = function () { return this.btn[BTN_ENTER].stable; };

/* ----- live / derived data ----- */
P.addr = function (a) { return 'S' + this.d.unit + '.' + a; };
P.wifiOk = function () { return this.st.espAlive && this.st.espMode === 'sta'; };
P.mqttOk = function () { return this.wifiOk() && this.st.mqttUp; };
P.netFresh = function () { return this.t - this.st.espLastData < 90000; };
P.extioLocked = function () { var a = this.errFind('GND'); return this.st.fuseBlown || !!(a && !a.acked); };
P.inLost = function (b) { return !this.io[b].chipOk; };
P.tempCount = function () { return this.d.sensors.length; };

P.ioUpdate = function () {
	var d = this.d, m = this.io[0], e = this.io[1], dv = d.devices, now = this.t;
	var rel = 0, pwm = [0, 0, 0, 0, 0, 0, 0, 0, 0], erel = 0;
	dv.forEach(function (x) {
		if (x.type === 'shutter') {
			if (x.sdir && now >= x.stopAt) x.sdir = 0;
			if (x.sdir === 1) rel |= 1 << 2;
			if (x.sdir === 2) rel |= 1 << 3;
			return;
		}
		if (x.on && x.timerEnd && now >= x.timerEnd) { x.on = 0; x.timerEnd = 0; }
		var o = x.out[0];
		if (x.type === 'relay' && x.on) { if (o.charAt(0) === 'M') rel |= 1 << (parseInt(o.substr(3), 10) - 1); else erel |= 1 << (parseInt(o.substr(4), 10) - 1); }
		if (x.type === 'dimmer' && x.on) pwm[0] = x.level;
		if (x.type === 'rgb' && x.on) { pwm[1] = x.level * x.r / 255; pwm[2] = x.level * x.g / 255; pwm[3] = x.level * x.b / 255; }
	});
	var p = this.st.pulses, inp = 1 << 11, einp = 0;			// I12: a steady switch
	Object.keys(p).forEach(function (k) {
		if (now >= p[k]) { delete p[k]; return; }
		if (k.charAt(0) === 'M') inp |= 1 << (parseInt(k.substr(3), 10) - 1); else einp |= 1 << (parseInt(k.substr(4), 10) - 1);
	});
	m.rel = rel; m.pwm = pwm; m.inp = inp;
	var lock = this.extioLocked();
	e.rel = lock ? 0 : erel; e.pwm = [0, 0, 0, 0, 0, 0, 0, 0, 0]; e.inp = einp;
};

P.devToggle = function (i) {
	var x = this.d.devices[i];
	if (x.type === 'shutter') {
		if (x.sdir) { x.sdir = 0; return; }
		x.lastDir = x.lastDir === 1 ? 2 : 1;
		x.sdir = x.lastDir;
		x.stopAt = this.t + (x.sdir === 1 ? x.upDs : x.downDs) * 100;
		return;
	}
	x.on = x.on ? 0 : 1;
	x.timerEnd = (x.on && x.timer) ? this.t + x.timeS * 1000 : 0;
};

/* simulated house: wall buttons, thermostat, drifting values (live mode only) */
P.dataTick = function () {
	var st = this.st, d = this.d, now = this.t, self = this;
	if (now < st.nextData) return;
	st.nextData = now + 100;
	if (now >= st.nextEvent) {
		st.nextEvent = now + 6000 + this.rand() * 10000;
		var pick = [0, 1, 2, 3, 5, 6][Math.floor(this.rand() * 6)], x = d.devices[pick];
		var inp = x.inp[x.type === 'shutter' && x.sdir === 1 ? 1 : 0];
		if (inp && !(inp.charAt(0) === 'E' && !this.io[1].chipOk)) { st.pulses[inp] = now + 300; this.devToggle(pick); }
	}
	if (now < st.nextSlow) return;
	st.nextSlow = now + 2000;
	var heat = d.devices[4];
	d.sensors.forEach(function (s, i) {
		var target = s.base;
		if (i === 0) target = heat.on ? 2200 : 2080;
		s.v += Math.round((target - s.v) * 0.02 + (self.rand() - 0.5) * 4);
	});
	if (d.sensors[0].v < 2130) heat.on = 1;
	if (d.sensors[0].v > 2160) heat.on = 0;
	var h = d.meters[0].vals, hp = d.meters[1].vals;
	var pw = Math.max(900, Math.min(3400, h[6][3] + (this.rand() - 0.5) * 160));
	h[6][3] = Math.round(pw);
	h[7][3] += pw * 2 / 3600000;
	hp[2][3] = heat.on ? Math.round(760 + this.rand() * 60) : Math.round(4 + this.rand() * 3);
	hp[5][3] += hp[2][3] * 2 / 3600000;
	d.meters.forEach(function (m) { m.req += 2; });
	var b = d.bms[0];
	b.a = Math.max(-25, Math.min(18, Math.round((b.a + (this.rand() - 0.5) * 1.6) * 10) / 10));
	b.v = Math.round((52.9 + b.a * 0.012 + (this.rand() - 0.5) * 0.04) * 10) / 10;
	b.capR = Math.max(10, Math.min(b.capF, b.capR + b.a * 2 / 3600));
	b.soc = Math.round(b.capR / b.capF * 100);
	b.frames += 4;
	if (d.units) { d.tx = (d.tx || 1500) + 2; d.rx = (d.rx || 3000) + 4; }
};

/* scenario causes -> subsystem state -> error causes (sys_err) */
P.causes = function () {
	var st = this.st, d = this.d;
	this.errCause('SD', 'SD card missing', !st.sdMounted);
	this.errCause('CONFIG', 'Config: ' + st.cfgSrc, st.cfgSrc !== 'SD');
	this.errCause('ESP', 'LINK no reply', st.espDead);
	var self = this;
	d.sensors.forEach(function (s, i) { self.errCause('TEMP' + i, 'Temp ' + s.name, s.state === 'err'); });
	this.errCause('EXTIO_LOST0', 'EXTIO E0 lost', !this.io[1].chipOk);
	this.errCause('GND', 'GND fuse blown', st.fuseBlown);
	if (st.ambSaveAt && this.t >= st.ambSaveAt) { st.ambSaveAt = 0; st.sdState = st.sdMounted ? 'ok' : 'nosd'; }
	if (st.espAlive) st.espLastData = this.t;
	if (st.portalBackAt && this.t >= st.portalBackAt && this.ui.soon !== M_WIFI) { st.portalBackAt = 0; st.espMode = 'sta'; st.mqttUp = false; this.after(2500, function () { this.st.mqttUp = true; }); }
	if (st.scanning && this.t >= st.scanning) { st.scanning = 0; st.scanSerial++; }
	if (st.factoryActive && this.t >= st.factoryAt) { this.resetCause = 'software'; this.warm = true; this.startMcu(true); }
};

/* ----- errors (sys_err.c) ----- */
P.errFind = function (k) { for (var i = 0; i < this.errs.length; i++) if (this.errs[i].key === k) return this.errs[i]; return null; };
P.errCause = function (key, text, on) {
	var a = this.errFind(key);
	if (on) {
		if (a) {
			if (!a.cause) { a.cause = 1; if (!a.active) { a.active = 1; a.cnt++; a.up = this.t; } }
			return;
		}
		this.errs.push({ key: key, text: text, active: 1, acked: 0, cause: 1, cnt: 1, up: this.t, id: ++this.errId, gone: 0 });
		this.errSerial++;
	}
	else if (a && a.cause) { a.cause = 0; a.gone = this.t; }
};
P.errService = function () {
	for (var i = 0; i < this.errs.length; i++) {
		var a = this.errs[i];
		if (!a.cause && a.active && this.t - a.gone >= this.clearHoldMs) {
			a.active = 0;
			if (a.acked) this.errs.splice(i--, 1);
		}
	}
};
P.errUnacked = function () { return this.errs.filter(function (a) { return !a.acked; }).length; };
P.errCount = function () { return this.errs.length; };
P.errHeader = function () { return this.errUnacked() > 0; };
P.errAlarm = function () { return this.errUnacked() > 0; };
P.errAckAll = function () {
	for (var i = 0; i < this.errs.length; i++) {
		var a = this.errs[i];
		if (a.acked) continue;
		a.acked = 1;
		if (!a.active) this.errs.splice(i--, 1);
	}
};
P.errLine = function (pos) {
	var s = this.errs.slice().sort(function (a, b) {
		if (a.acked !== b.acked) return a.acked - b.acked;
		if (a.up !== b.up) return b.up - a.up;
		return b.id - a.id;
	})[pos];
	if (!s) return null;
	var mark = !s.active ? '-' : s.acked ? ' ' : '*';
	var c = s.cnt > 1 ? ' x' + s.cnt : '';				// 15 characters fit after the mark: the text is cut, the count stays (dev133)
	return mark + (c ? s.text.slice(0, 15 - c.length) : s.text) + c;
};

/* ----- clock (ESP time) ----- */
P.timeNow = function () {
	if (this.fixedTime) return this.fixedTime;
	var dt = new Date();
	return { ok: 1, h: dt.getHours(), m: dt.getMinutes(), s: dt.getSeconds(), wday: dt.getDay() || 7, mo: dt.getMonth() + 1, dd: dt.getDate() };
};

/* ------------------------------------------------------- drawing (OLED.c) --- */

P.clear = function () { this.fb.fill(0); };
P.ps = function (x, y, m) { if (x < 0 || x >= W || y < 0 || y >= H) return; this.fb[y * W + x] = m ? 1 : 0; };
P.dp = function (x, y) { this.ps(x, y, 1); };
P.hline = function (x, y, len, m) { for (var i = 0; i < len; i++) this.ps(x + i, y, m); };
P.vline = function (x, y, len) { for (var i = 0; i < len; i++) this.ps(x, y + i, 1); };
P.rect = function (x1, y1, x2, y2) {
	this.hline(x1, y1, x2 - x1 + 1, 1); this.hline(x1, y2, x2 - x1 + 1, 1);
	this.vline(x1, y1, y2 - y1); this.vline(x2, y1, y2 - y1);
};
P.rectFill = function (x1, y1, x2, y2, m) { for (var x = x1; x <= x2; x++) for (var y = y1; y <= y2; y++) this.ps(x, y, m); };
P.line = function (x0, y0, x1, y1) {
	var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), steep = dy > dx, t;
	if (steep) { t = x0; x0 = y0; y0 = t; t = x1; x1 = y1; y1 = t; t = dx; dx = dy; dy = t; }
	if (x0 > x1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
	var ys = (y0 < y1) ? 1 : -1, err = dx >> 1;
	for (; x0 <= x1; x0++) {
		if (steep) this.dp(y0, x0); else this.dp(x0, y0);
		err -= dy;
		if (err < 0) { y0 += ys; err += dx; }
	}
};
P.box = function (x, y, w, h) { for (var j = y; j < y + h; j++) for (var i = x; i < x + w; i++) this.ps(i, j, 1); };

P.chW = function (c) { if (this.font === 1) { var g = SEG[c]; return g ? g.w : 0; } return 6; };
P.strW = function (s) { var w = 0; for (var i = 0; i < s.length; i++) w += this.chW(s.charAt(i)); return w; };
P.drawChar = function (c, x, y, m) {
	var i, j, on;
	if (this.font === 1) {
		var g = SEG[c];
		if (!g) return;
		for (i = 0; i < g.w; i++) for (j = 0; j < 16; j++) { on = (g.b[i * 2 + (j >> 3)] >> (j & 7)) & 1; this.ps(x + i, y + j, m ? on : !on); }
		return;
	}
	var k = c.charCodeAt(0) - 32;
	if (k < 0 || k > 94) k = 31;
	for (i = 0; i < 6; i++) {
		var col = i < 5 ? F5[k * 5 + i] : 0;
		for (j = 0; j < 8; j++) { on = (col >> j) & 1; this.ps(x + i, y + j, m ? on : !on); }
	}
};
P.text = function (x, y, s, m) {
	if (m === undefined) m = 1;
	for (var i = 0; i < s.length; i++) { var c = s.charAt(i); this.drawChar(c, x, y, m); x += this.chW(c); }
};
P.textR = function (right, y, s) { var w = this.strW(s); this.text(w < right ? right - w : 0, y, s, 1); };
P.row = function (r, label, v) { this.text(2, ROW_Y(r), label, 1); this.textR(CONTENT_R + 1, ROW_Y(r), v); };
P.fitW = function (s, maxW) { while (s.length > 1 && this.strW(s) > maxW) s = s.substr(0, s.length - 1); return s; };

/* ------------------------------------------------------------ boot (ui_boot.c) --- */

P.bootStart = function () {
	var st = this.st;
	this.boot = { phase: 0, frame: 0, tFrame: this.t - 50, ledK: 100, ledStep: 0, listShown: 0, rnd: (this.t ^ 0x5EED) >>> 0, steps: [] };
	if (this.o.frozen) this.boot.rnd = 0x5EED;
	var b = this.boot.steps;
	b[0] = ['I2C buses', 1, 'OK'];
	b[1] = ['SD card', st.sdMounted ? 1 : 3, st.sdMounted ? 'OK' : 'FAIL'];
	b[2] = ['Config', st.cfgSrc === 'SD' ? 1 : 2, st.cfgSrc === 'SD' ? 'OK' : st.cfgSrc];
	b[3] = ['IO image', 1, 'OK'];
	this.ui.displayOn = 1;
	this.clear(); this.ver++;
};
P.bootRnd = function () { this.boot.rnd = (Math.imul(this.boot.rnd, 1664525) + 1013904223) >>> 0; return this.boot.rnd >>> 16; };
P.bootFinish = function () {
	this.boot = null;
	var u = this.ui;
	u.cur = 0; u.view = -1; u.dirty = 1; u.scr = 0; u.lastInput = this.t;
	this.buildPages();
};
P.bootService = function () {
	var b = this.boot;
	if (this.q.length) { this.q.length = 0; this.bootFinish(); return; }
	if (b.phase === 0) {
		if (this.t - b.tFrame < 50) return;
		b.tFrame = this.t;
		if (b.frame >= 112) {
			b.steps[4] = ['LINK', this.st.espAlive ? 1 : 2, this.st.espAlive ? 'OK' : '--'];
			b.phase = 1; b.listShown = 0; b.tFrame = this.t - 150;
			return;
		}
		this.drawFrame(b.frame++);
		return;
	}
	if (b.listShown <= 5) {
		if (this.t - b.tFrame < 150) return;
		b.tFrame = this.t;
		b.listShown++;
		this.drawList(b.listShown);
		return;
	}
	if (this.t - b.tFrame >= 1200) this.bootFinish();
};

P.pp = function (x, y) {
	var b = this.boot;
	if (y < 0 || y >= H || y > b.clipY) return;
	if (y >= b.glY0 && y < b.glY1) x += b.glDx;
	if (x < 0 || x >= W) return;
	this.fb[y * W + x] = 1;
};
P.bline = function (x0, y0, x1, y1) {
	var dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1, err = dx + dy;
	for (;;) {
		this.pp(x0, y0);
		if (x0 === x1 && y0 === y1) break;
		var e2 = 2 * err;
		if (e2 >= dy) { err += dy; x0 += sx; }
		if (e2 <= dx) { err += dx; y0 += sy; }
	}
};
P.bcircle = function (x0, y0, r) {
	var x = r, y = 0, err = 1 - r;
	while (x >= y) {
		this.pp(x0 + x, y0 + y); this.pp(x0 - x, y0 + y); this.pp(x0 + x, y0 - y); this.pp(x0 - x, y0 - y);
		this.pp(x0 + y, y0 + x); this.pp(x0 - y, y0 + x); this.pp(x0 + y, y0 - x); this.pp(x0 - y, y0 - x);
		y++;
		if (err < 0) err += 2 * y + 1; else { x--; err += 2 * (y - x) + 1; }
	}
};
P.logoDraw = function (size, cx, cy) {
	var s = size / 176;
	function tx(v) { return Math.floor(cx + (v - 100) * s); }
	function ty(v) { return Math.floor(cy + (v - 100) * s); }
	for (var i = 0; i < LOGO.length; i++) {
		var g = LOGO[i];
		if (!g[0]) { this.bline(tx(g[1]), ty(g[2]), tx(g[5]), ty(g[6])); continue; }
		var px = tx(g[1]), py = ty(g[2]);
		for (var k = 1; k <= 8; k++) {
			var t = k / 8, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
			var nx = tx(a * g[1] + b * g[3] + c * g[5]), ny = ty(a * g[2] + b * g[4] + c * g[6]);
			this.bline(px, py, nx, ny);
			px = nx; py = ny;
		}
	}
	var r = Math.floor(4 * s + 0.5);
	if (r < 1) r = 1;
	for (var n = 0; n < 6; n++) this.bcircle(tx(LOGO_NODE[n][0]), ty(LOGO_NODE[n][1]), r);
};
P.bigChar = function (g, x0, y0) {
	for (var r = 0; r < 7; r++) for (var c = 0; c < 5; c++)
		if (BIG[g][r] & (0x10 >> c)) this.rectFill(x0 + c * 2, y0 + r * 2, x0 + c * 2 + 1, y0 + r * 2 + 1, 1);
};
P.drawFrame = function (f) {
	var b = this.boot, t = f * 50, x, y;
	if (b.ledStep < 10 && t >= 2800 + b.ledStep * 65) { b.ledStep++; b.ledK -= 10; }
	this.clear(); this.ver++;
	b.clipY = H; b.glY0 = b.glY1 = 0; b.glDx = 0;
	if (t < 350) {
		var w = Math.floor(ease(t / 350) * 64);
		for (x = 64 - w; x < 64 + w; x++) { this.pp(x, 31); this.pp(x, 32); }
		return;
	}
	if (t < 600) {
		var h = Math.floor(ease((t - 350) / 150) * 32);
		for (y = 32 - h; y < 32 + h; y++) for (x = 0; x < W; x++) if (t < 500 || ((x + y) & 1) === 0) this.pp(x, y);
		return;
	}
	var sy = -1;
	if (t < 1800) sy = b.clipY = Math.floor((t - 600) * H / 1200);
	else if (t < 2400 && this.bootRnd() % 100 > 45) {
		b.glY0 = this.bootRnd() % 56;
		b.glY1 = b.glY0 + 2 + this.bootRnd() % 6;
		b.glDx = (this.bootRnd() & 1) ? 3 : -3;
	}
	var k = ease((t - 2600) / 500);
	this.logoDraw(64 - 20 * k, 64, 32 - 10 * k);
	b.glY0 = b.glY1 = 0;
	if (sy >= 0) for (x = 0; x < W; x++) this.pp(x, sy);
	if (t >= 3100) for (var i = 0; i < 7; i++) this.bigChar((t >= 3300 + i * 150) ? i : 7 + (this.bootRnd() & 1), 23 + i * 12, 48);
};
P.drawList = function (shown) {
	var b = this.boot, done = 0;
	this.clear(); this.ver++; this.font = 0;
	var s = 'AktIOme ' + this.d.stmFw;
	this.text(Math.floor((W - this.strW(s) - 1) / 2), 1, s, 1);		// CENTER
	this.line(0, 10, 127, 10);
	for (var i = 0; i < 5 && i < shown; i++) {
		var st = b.steps[i];
		if (!st) continue;
		var y = 13 + i * 8, mark = st[1] === 0 ? '[ ]' : st[1] === 1 ? '[x]' : '[!]';
		this.text(2, y, mark + ' ' + st[0], 1);
		this.text(W - this.strW(st[2]) - 1, y, st[2], 1);				// RIGHT
		if (st[1] !== 0) done++;
	}
	this.rect(2, 55, 125, 62);
	var w = Math.floor(122 * done / 5);
	if (w) this.rectFill(4, 57, 3 + w, 60, 1);
};

/* ---------------------------------------------------------- pages (ui_oled.c) --- */

P.pageFind = function (p, from, to) {
	var l = this.ui.pages;
	if (p) for (var i = from; i < to; i++) if (l[i].type === p.type && l[i].arg === p.arg) return i;
	return from;
};
/* the round: Home, IO pages, Errors; after them the pages of the Status group */
P.buildPages = function () {
	var u = this.ui, d = this.d, p = [], i, pc = u.pages[u.cur], pv = u.pages[u.count + Math.max(0, u.view)];
	p.push({ type: P_HOME, arg: 0 });
	for (i = 0; i < this.io.length; i++) if (this.io[i].present) p.push({ type: P_IO, arg: i });
	p.push({ type: P_ERRORS, arg: 0 });
	var count = p.length;
	p.push({ type: P_NET, arg: 0 }, { type: P_MQTT, arg: 0 }, { type: P_STORAGE, arg: 0 }, { type: P_BUSES, arg: 0 });
	if (d.units) {
		for (var pg = 0, cnt = this.unitsShown().length; pg === 0 || pg * UNITS_PER_PAGE < cnt; pg++) p.push({ type: P_UNITS, arg: pg });
		d.peers.forEach(function (x) { p.push({ type: P_RIO, arg: x.u << 3 }); });
	}
	p.push({ type: P_SYSTEM, arg: 0 }, { type: P_CHIP, arg: 0 });
	if (d.wdg) p.push({ type: P_RESTARTS, arg: 0 });
	u.pages = p; u.count = count;
	u.cur = this.pageFind(pc, 0, count);
	if (u.view >= 0) u.view = this.pageFind(pv, count, p.length) - count;
};
P.unitsShown = function () {
	var l = [this.d.unit];
	this.d.peers.forEach(function (x) { l.push(x.u); });
	return l.sort();
};

P.tokens = function () {
	var s = '';
	if (this.wifiOk()) s += 'W';
	if (this.mqttOk()) s += s ? ' M' : 'M';
	if (this.st.sdMounted) s += s ? ' SD' : 'SD';
	if (this.errHeader()) s += s ? ' !' : '!';
	return s;
};
P.header = function (title) {
	this.rectFill(0, 0, HEADER_W - 1, 9, 1);
	this.text(2, 1, title, 0);
	var st = this.tokens();
	if (st) this.text(HEADER_W - 1 - this.strW(st), 1, st, 0);
};
P.nav = function (pos, count) {
	for (var k = 0; k < 3; k++) for (var dx = -k; dx <= k; dx++) { this.dp(NAV_X + dx, 13 + k); this.dp(NAV_X + dx, 51 - k); }
	this.rect(NAV_X - 1, 19, NAV_X + 1, 46);
	var span = 26, th = count > 1 ? Math.floor(span / count) : span;
	if (th < 3) th = 3;
	var ty = 20 + (count > 1 ? Math.floor((span - th) * pos / (count - 1)) : 0);
	this.rectFill(NAV_X, ty, NAV_X, ty + th - 1, 1);
	this.line(NAV_X + 2, 56, NAV_X + 2, 60);
	this.line(NAV_X - 3, 60, NAV_X + 2, 60);
	this.dp(NAV_X - 2, 59);
	this.dp(NAV_X - 2, 61);
};
P.seg7 = function (x, y, w, h, t, d) {
	var s = SEG7[d <= 9 ? d : 10], mid = Math.floor((h - t) / 2);
	if (s & 0x01) this.box(x + t, y, w - 2 * t, t);
	if (s & 0x40) this.box(x + t, y + mid, w - 2 * t, t);
	if (s & 0x08) this.box(x + t, y + h - t, w - 2 * t, t);
	if (s & 0x20) this.box(x, y + t - 1, t, mid - t + 2);
	if (s & 0x02) this.box(x + w - t, y + t - 1, t, mid - t + 2);
	if (s & 0x10) this.box(x, y + mid + t - 1, t, h - mid - 2 * t + 2);
	if (s & 0x04) this.box(x + w - t, y + mid + t - 1, t, h - mid - 2 * t + 2);
};
P.seg72 = function (x, y, w, h, t, step, v) {
	this.seg7(x, y, w, h, t, v <= 99 ? Math.floor(v / 10) : 0xFF);
	this.seg7(x + step, y, w, h, t, v <= 99 ? v % 10 : 0xFF);
};

P.icon = function (x, y, b, m) { for (var j = 0; j < 11; j++) for (var i = 0; i < 11; i++) if ((b[j] >> i) & 1) this.ps(x + i, y + j, m); };
P.modeLabel = function () { var h = this.d.houses[this.d.house].substr(0, 7); return h.charAt(0).toUpperCase() + h.substr(1); };
P.chipLabel = function () { var a = Math.abs(this.d.cpuT); return Math.floor(a / 10) + '.' + (a % 10) + 'C' + (this.d.cpuT > this.d.tempMax * 10 ? '!' : ''); };
P.netLabel = function () {
	if (!this.netFresh()) return NA;
	return this.st.espMode === 'sta' ? this.d.rssi + 'dBm' : this.st.espMode === 'ap' ? 'setup' : 'down';
};
P.errLabel = function () {
	var eu = this.errUnacked(), ec = this.errCount();
	return eu ? eu + ' error' + (eu > 1 ? 's' : '') : ec ? ec + ' active' : 'All OK';
};
/* home page (dev143): large clock, date, IP address + Wi-Fi, processor temperature + errors */
P.pgHome = function () {
	var tm = this.timeNow(), st = this.st, d = this.d, a, v;
	this.seg72(16, 12, 15, 21, 3, 18, tm.ok ? tm.h : 0xFF);
	this.box(52, 18, 3, 3);
	this.box(52, 25, 3, 3);
	this.seg72(58, 12, 15, 21, 3, 18, tm.ok ? tm.m : 0xFF);
	a = tm.ok ? (tm.wday >= 1 && tm.wday <= 7 ? WD[tm.wday - 1] : '') + ' ' + pad2(tm.mo) + '-' + pad2(tm.dd) : 'no time yet';
	this.text(Math.floor((HEADER_W - this.strW(a)) / 2), 35, a, 1);
	this.box(0, 44, CONTENT_R + 1, 1);
	v = this.netLabel();
	a = !this.netFresh() ? 'no IP' : st.espMode === 'sta' ? d.ip : st.espMode === 'ap' ? d.apIp : 'no IP';
	if (a.length + v.length > 19) { if (v.indexOf('dBm') >= 0) v = v.replace('dBm', ''); else a = '-'; }
	this.text(2, 47, a, 1);
	this.textR(CONTENT_R + 1, 47, v);
	a = 'CPU ' + this.chipLabel(); v = this.errLabel();
	this.text(2, 56, a.length + v.length > 18 ? a.substr(4) : a, 1);
	this.textR(CONTENT_R + 1, 56, v);
};
P.pgIo = function (b) {
	var io = this.io[b], lost = this.inLost(b), i, x;
	this.text(2, 13, 'I', 1);
	for (i = 0; i < io.nIn; i++) { x = 10 + i * 8; if (!lost && ((io.inp >> i) & 1)) this.rectFill(x, 13, x + 5, 18, 1); else this.rect(x, 13, x + 5, 18); }
	this.text(2, 23, 'R', 1);
	for (i = 0; i < io.nRel; i++) { x = 10 + i * 8; if ((io.rel >> i) & 1) this.rectFill(x, 23, x + 5, 28, 1); else this.rect(x, 23, x + 5, 28); }
	this.text(2, 36, 'P', 1);
	for (i = 0; i < io.nPwm; i++) {
		x = 10 + i * 12;
		this.rect(x, 33, x + 9, 48);
		var h = Math.floor((io.pwm[i] || 0) * 14 / 1000);
		if (h) this.rectFill(x + 1, 47 - h + 1, x + 8, 47, 1);
	}
	if (!io.chipOk) this.text(2, 54, 'OFFLINE ' + Math.floor((this.t - io.lostAt) / 1000) + 's', 1);
};
P.pgRio = function (arg) {
	var u = arg >> 3, i, x, seed = u * 7;
	this.text(2, 13, 'I', 1);
	for (i = 0; i < 13; i++) { x = 10 + i * 8; if (i === (seed % 13)) this.rectFill(x, 13, x + 5, 18, 1); else this.rect(x, 13, x + 5, 18); }
	this.text(2, 23, 'R', 1);
	for (i = 0; i < 6; i++) { x = 10 + i * 8; if (i === u) this.rectFill(x, 23, x + 5, 28, 1); else this.rect(x, 23, x + 5, 28); }
	this.text(2, 33, 'P', 1);
	for (i = 0; i < 9; i++) { x = 10 + i * 8; if (i === 0) this.rectFill(x, 33, x + 5, 38, 1); else this.rect(x, 33, x + 5, 38); }
	this.text(2, 47, 'PWM: on/off only', 1);
};
P.pgUnits = function (pg) {
	var list = this.unitsShown(), d = this.d;
	for (var r = 0; r < UNITS_PER_PAGE; r++) {
		var i = pg * UNITS_PER_PAGE + r;
		if (i >= list.length) break;
		var u = list[i], l = 'U' + u;
		if (u === d.unit) this.row(r, l, 'self run');
		else this.row(r, l, 'ok ' + d.peers.filter(function (x) { return x.u === u; })[0].fw);
	}
	this.row(UNITS_PER_PAGE, 'tx/rx', (d.tx || 1532) + '/' + (d.rx || 3071));
};

/* dev_state_str (dev.c) */
P.devState = function (i) {
	var x = this.d.devices[i], left;
	if (x.type === 'shutter') {
		if (!x.sdir) return 'STOP';
		left = Math.max(0, Math.floor((x.stopAt - this.t) / 1000) + 1);
		return (x.sdir === 1 ? 'UP' : 'DOWN') + ' ' + Math.floor(left / 60) + ':' + pad2(left % 60);
	}
	var on = (x.type === 'relay') ? 'ON' : Math.floor((x.level + 5) / 10) + '%';
	if (!x.on) return 'OFF';
	if (x.timerEnd) { left = Math.max(0, Math.floor((x.timerEnd - this.t) / 1000) + 1); return on + ' ' + Math.floor(left / 60) + ':' + pad2(left % 60); }
	return on;
};
/* ---- lists (Menu -> Devices / Sensors / Meters / Batteries): name + live value, ENTER = details ---- */
P.listCount = function (id) { var d = this.d; return (id === M_DEV ? d.devices : id === M_SENS ? d.sensors : id === M_MTR ? d.meters : d.bms).length; };
P.listItem = function (id, i) {
	var d = this.d, x, n, v;
	if (id === M_DEV) { n = d.devices[i].name; v = this.devState(i); }
	else if (id === M_SENS) { x = d.sensors[i]; n = x.name.substr(0, 12); v = this.tempVal(x) + (x.state === 'ok' ? ' C' : ''); }
	else if (id === M_MTR) { x = d.meters[i]; n = x.name; var m = x.vals[x.main]; v = this.mval(m) + (m[1] ? ' ' + m[1] : ''); }
	else { x = d.bms[i]; n = x.name; v = fixed(x.soc, 0) + '% ' + fixed(x.v, 1) + 'V'; }
	return [n.substr(0, Math.min(15, Math.max(0, 18 - v.length))), v];
};
P.listRow = function (r, sel, name, v) {
	var y = ROW_Y(r), w = this.strW(v);
	if (sel) this.rectFill(0, y - 1, CONTENT_R + 1, y + 7, 1);
	this.text(3, y, name, sel ? 0 : 1);
	this.text(w < CONTENT_R ? CONTENT_R - w : 0, y, v, sel ? 0 : 1);
};
P.pgList = function () {
	var u = this.ui, n = this.listCount(u.lst), pos = u.lstSel[u.lst], first = pos >= MENU_ROWS ? pos - MENU_ROWS + 1 : 0;
	for (var i = first; i < n && i < first + MENU_ROWS; i++) { var it = this.listItem(u.lst, i); this.listRow(i - first, i === pos, it[0], it[1]); }
};
P.tempVal = function (s) { return s.state === 'err' ? 'n/a' : centi(s.v); };
P.mval = function (v) { return fixed(v[3], v[2]); };
P.pgBms = function (i) {
	var b = this.d.bms[i];
	this.row(0, 'SOC', fixed(b.soc, 0) + ' %  ' + fixed(b.v, 1) + ' V');
	this.row(1, 'I/P', fixed(b.a, 1) + 'A ' + fixed(b.v * b.a, 0) + 'W');
	this.row(2, 'Cell', fixed(b.cmin, 3) + '-' + fixed(b.cmax, 3));
	this.row(3, 'Delta/Tmax', fixed(b.delta, 0) + 'mV ' + fixed(b.tmax, 0) + 'C');
	if (b.alarm !== 'ok') this.row(4, 'Alarm', fit(b.alarm, 13));
	else this.row(4, 'Chg/Dsg', (b.chg ? 'ON' : 'OFF') + ' / ' + (b.dsg ? 'ON' : 'OFF'));
};

/* device details (pg_detail) for the demo types: relay, dimmer, rgb, shutter */
P.detSubCount = function (x) { return x.type === 'relay' || x.type === 'shutter' ? 2 : 3; };
P.addrList = function (a) { return a.length ? this.addr(a[0]) + (a.length > 1 ? ' +' + (a.length - 1) : '') : '-'; };
P.pgDetail = function () {
	var u = this.ui, x = this.d.devices[u.det], pwm = (x.type === 'dimmer' || x.type === 'rgb'), subs = this.detSubCount(x);
	var rest = x.restore;
	function ds(ms) { return Math.floor(ms / 1000) + '.' + Math.floor((ms % 1000) / 100) + ' s'; }
	if (u.detSub === 0) {
		if (x.type === 'relay' || pwm) this.row(0, 'Type', (x.type === 'relay' ? 'relay' : x.type === 'dimmer' ? 'dimmer' : 'rgb') + ' ' + x.mode);
		else this.row(0, 'Type', 'shutter');
		this.row(1, 'In', this.addrList(x.inp));
		this.row(2, 'Out', this.addrList(x.out));
		if (pwm) this.row(3, 'Range', x.minP + '-' + x.maxP + '% ' + x.curve);
		else if (x.type === 'shutter') this.row(3, 'Up/down', Math.floor(x.upDs / 10) + '.' + (x.upDs % 10) + '/' + Math.floor(x.downDs / 10) + '.' + (x.downDs % 10) + ' s');
		else this.row(3, 'Timer', x.timer ? x.timeS + ' s' : 'off');
		this.row(4, 'State', this.devState(u.det));
	}
	else if (u.detSub === 1 && pwm) {
		this.row(0, 'Long press', x.dim ? 'dim ' + x.dim + ' s' : 'stay on');
		this.row(1, 'Fade', ds(x.fadeMs));
		this.row(2, 'On level', x.onPct ? x.onPct + '%' : 'last');
		this.row(3, 'Timer', x.timer ? x.timeS + ' s' : 'off');
		this.row(4, 'Restore', rest);
	}
	else if (u.detSub === 1 && x.type === 'shutter') {
		this.row(0, 'MQTT', fit(x.mqtt, 13));
		this.row(1, 'Dead time', ds(x.deadMs));
		this.row(2, 'Input', x.inMode);
		if (x.inMode !== 'switch') this.row(3, 'Long press', ds(x.longMs));
	}
	else {
		this.row(0, 'MQTT', fit(x.mqtt, 13));
		this.row(1, 'Payload', fit('ON/OFF', 12));
		if (x.type === 'relay') {
			this.row(2, 'Restore', rest);
			if (x.inp.length) this.row(3, 'Long press', ds(x.longMs));
		}
		else if (x.type === 'rgb') {
			var h = function (v) { return (v < 16 ? '0' : '') + v.toString(16).toUpperCase(); };
			this.row(2, 'Colour', '#' + h(x.r) + h(x.g) + h(x.b));
			this.row(3, 'Double', x.color ? 'colour wheel' : 'off');
		}
		else this.row(2, 'Double', 'off');
	}
	if (subs > 1) { this.text(2, 57, 'enter: more', 1); this.textR(CONTENT_R + 1, 57, (u.detSub + 1) + '/' + subs); }
};
P.pgSensor = function () {
	var u = this.ui, s = this.d.sensors[u.sdet];
	if (u.sdetSub === 0) {
		this.row(0, 'ROM', s.rom);
		this.row(1, 'Value', this.tempVal(s) + (s.state === 'ok' ? ' C' : ''));
		this.row(2, 'Status', s.state === 'ok' ? 'ok' : s.err);
		this.row(3, 'Offset', '+0.00 C');
		this.row(4, 'Bad reads', String(s.errors));
	}
	else {
		this.row(0, 'Type', 'DS18B20');
		this.row(1, 'On bus', s.found ? 'yes' : 'not found');
		this.row(2, 'MQTT', fit(s.mqtt, 13));
		this.row(3, 'Raw', s.state === 'ok' ? centi(s.v) + ' C' : '--');
		this.row(4, 'Fails', s.fail + ' in a row');
	}
	this.text(2, 57, 'enter: more', 1);
	this.textR(CONTENT_R + 1, 57, (u.sdetSub + 1) + '/2');
};
P.mdetSubCount = function (m) { return 1 + Math.floor((m.vals.length + 4) / 5); };
P.pgMdetail = function () {
	var u = this.ui, m = this.d.meters[u.mdet], subs = this.mdetSubCount(m);
	if (u.mdetSub === 0) {
		this.row(0, 'Type', fit(m.prof, 14));
		this.row(1, 'Address', m.addr + ' @' + m.baud);
		this.row(2, 'Status', 'ok ' + (this.frozen ? 0 : Math.floor((this.t % 2000) / 1000)) + 's');
		this.row(3, 'Req / err', m.req + ' / ' + m.err);
		this.row(4, 'MQTT', fit(m.mqtt, 13));
	}
	else {
		var first = (u.mdetSub - 1) * 5;
		for (var r = 0; r < 5 && first + r < m.vals.length; r++) {
			var v = m.vals[first + r];
			this.row(r, v[0], v[1] ? this.mval(v) + ' ' + v[1] : this.mval(v));
		}
	}
	this.text(2, 57, 'enter: more', 1);
	this.textR(CONTENT_R + 1, 57, (u.mdetSub + 1) + '/' + subs);
};
P.pgBdetail = function () {
	var u = this.ui, b = this.d.bms[u.bdet];
	if (u.bdetSub === 0) this.pgBms(u.bdet);
	else if (u.bdetSub === 1) {
		this.row(0, 'Address', (b.src === 'RS485' ? 'RS485 ' : 'CAN ') + b.addr);
		this.row(1, 'Status', 'ok ' + (this.frozen ? 1 : Math.floor((this.t % 2000) / 1000)) + 's');
		this.row(2, 'Frames', String(b.frames));
		this.row(3, 'Cap Ah', fixed(b.capR, 1) + '/' + fixed(b.capF, 1));
		this.row(4, 'Cycles/SOH', b.cycles + ' / ' + b.soh + '%');
	}
	else {
		this.row(0, 'Temp min/max', b.tmin + '/' + b.tmax + ' C');
		this.row(1, 'Temp MOS', b.tmos + ' C');
		this.row(2, 'Chg/Dsg', (b.chg ? 'ON' : 'OFF') + ' / ' + (b.dsg ? 'ON' : 'OFF'));
		this.row(3, 'Bal/Heat', (b.bal ? 'ON' : 'OFF') + ' / ' + (b.heat ? 'ON' : 'OFF'));
		this.row(4, 'Alarm', fit(b.alarm, 13));
	}
	this.text(2, 57, 'enter: more', 1);
	this.textR(CONTENT_R + 1, 57, (u.bdetSub + 1) + '/3');
};

P.presetFind = function (c) {
	for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i][1] === c[0] && PRESETS[i][2] === c[1] && PRESETS[i][3] === c[2]) return i;
	return -1;
};
P.grpList = function (g) {
	var d = this.d;
	return GRPS[g][1].filter(function (i) { return !(i === M_UNITS && !d.units) && !(i === M_RESTARTS && !d.wdg); });
};
P.menuPos = function (it) { return Math.max(0, it.indexOf(this.ui.menuSel)); };
P.pgGroups = function () {
	for (var g = 0; g < GRPS.length; g++) {
		var y = 11 + g * 13, sel = g === this.ui.menuGrp, m = sel ? 0 : 1;
		var v = g === 0 ? this.modeLabel() : g === 1 ? String(this.d.devices.length) : g === 2 ? this.errLabel() : '~';
		if (sel) this.rectFill(0, y, CONTENT_R + 1, y + 12, 1);
		this.icon(3, y + 1, IC_GRP[g], m);
		this.text(19, y + 3, GRPS[g][0], m);
		this.text(CONTENT_R - this.strW(v), y + 3, v, m);
	}
};
P.pgMenu = function () {
	var u = this.ui, d = this.d, it = this.grpList(u.menuGrp), pos = this.menuPos(it), first = pos >= MENU_ROWS ? pos - MENU_ROWS + 1 : 0;
	for (var k = first; k < it.length && k < first + MENU_ROWS; k++) {
		var i = it[k], v = '';
		if (i <= M_BMS && i !== M_SCAN) v = String(this.listCount(i));
		else if (i === M_AMB) { var p = this.presetFind(d.amb); v = p >= 0 ? PRESETS[p][0] : 'custom'; }
		else if (i === M_UNIT) v = d.unit + (d.unitAuto ? ' auto' : '');
		else if (i === M_HOUSE) v = this.modeLabel();
		else if (i === M_NET) v = this.netLabel();
		else if (i === M_NET + 1) v = !this.netFresh() ? NA : this.mqttOk() ? 'ok' : 'down';
		else if (i === M_NET + 2) v = this.st.sdMounted ? 'SD ok' : 'no SD';
		else if (i === M_UNITS) v = String(d.peers.length);
		else if (i === M_CHIP) v = this.chipLabel();
		else if (i === M_RESTARTS) v = String(d.wdg.nwdg + d.wdg.ncrash);
		this.listRow(k - first, k === pos, MENU[i], v);
	}
};
P.pgDip = function () {
	var bx = 6, by = 13, bw = 80, bh = 44, id = this.ui.dipId;
	this.rect(bx, by, bx + bw - 1, by + bh - 1);
	this.text(bx + 3, by + 1, 'ON', 1);
	this.line(bx + 19, by + 2, bx + 19, by + 6);
	this.line(bx + 18, by + 3, bx + 20, by + 3);
	this.line(bx + 17, by + 4, bx + 21, by + 4);
	for (var k = 0; k < 4; k++) {
		var on = k < 3 ? (id & 1) : ((id >> 1) & 1), sx = bx + 6 + k * 18, sy = by + 10, sw = 14, sh = 26;
		this.rect(sx, sy, sx + sw - 1, sy + sh - 1);
		if (on) this.rectFill(sx + 2, sy + 2, sx + sw - 3, sy + 12, 1);
		else this.rectFill(sx + 2, sy + sh - 13, sx + sw - 3, sy + sh - 3, 1);
		this.text(sx + 4, by + bh - 8, String(k + 1), 1);
	}
	this.text(91, 15, 'ID ' + id, 1);
	this.text(88, 33, 'found', 1);
	this.text(94, 44, (id === 0 && this.io[1].present && this.io[1].chipOk) ? 'yes' : '-', 1);
};
P.pgRestart = function () {
	var msg = this.ui.restartAt ? 'Restarting...' : 'Restart panel?';
	this.text(Math.floor((CONTENT_R - this.strW(msg)) / 2), 24, msg, 1);
	if (!this.ui.restartAt) { this.text(2, 46, 'enter: restart', 1); this.text(2, 55, 'hold enter: back', 1); }
};
P.pgScan = function () {
	var u = this.ui, st = this.st;
	if (u.scanAsked && (st.scanning || st.scanSerial === u.scanSeen)) { this.text(2, 28, 'Scanning...', 1); return; }
	if (u.scanAsked) {
		var ss = this.d.sensors, found = 0, cf = 0;
		ss.forEach(function (s) { if (s.state === 'ok') { found++; cf++; } });
		this.row(0, 'Found', String(found + (this.d.newSensors || 0)));
		this.row(1, 'Configured', cf + '/' + ss.length);
		this.row(2, 'New', String(this.d.newSensors || 0));
		if (this.d.newSensors) this.text(2, 40, 'new: see Sensors', 1);
		this.text(2, 49, 'enter: scan again', 1);
		this.text(2, 57, 'hold enter: back', 1);
		return;
	}
	this.text(2, 15, 'Search the 1-Wire', 1);
	this.text(2, 24, 'bus for sensors?', 1);
	this.text(2, 46, 'enter: start', 1);
	this.text(2, 55, 'hold enter: back', 1);
};
P.idInUse = function (u) { return this.d.units && u !== this.d.unit && this.d.peers.some(function (x) { return x.u === u; }); };
P.ownAddrCount = function () { var n = 0; this.d.devices.forEach(function (x) { n += x.inp.length + x.out.length; }); return n; };
P.pgUnitid = function () {
	var u = this.ui, d = this.d, s;
	if (u.uidConfirm) {
		this.text(2, 14, 'Set unit ' + u.uidSel + '?', 1);
		this.text(2, 25, u.uidCount + ' addr S' + d.unit + '->S' + u.uidSel, 1);
		if (this.idInUse(u.uidSel)) this.text(2, 34, 'ID in use on CAN!', 1);
		this.text(2, 46, 'enter: save', 1);
		this.text(2, 55, 'hold enter: cancel', 1);
		return;
	}
	this.text(2, 13, 'This unit: ' + d.unit + (d.unitAuto ? ' (auto)' : ''), 1);
	for (var i = 0; i < 8; i++) {
		var x = 1 + i * 14, y = 22, sel = i === u.uidSel;
		if (sel) this.rectFill(x, y, x + 11, y + 11, 1); else this.rect(x, y, x + 11, y + 11);
		this.text(x + 4, y + 3, String(i), sel ? 0 : 1);
		if (i === d.unit) this.line(x, y - 2, x + 11, y - 2);
		if (this.idInUse(i)) this.line(x, y + 13, x + 11, y + 13);
	}
	s = 'U' + u.uidSel + ': ' + (u.uidSel === d.unit ? 'this unit' : this.idInUse(u.uidSel) ? 'in use' : 'free');
	this.text(2, 37, s, 1);
	this.text(2, 46, u.uidMsg || 'enter: change', 1);
	this.text(2, 55, 'hold enter: back', 1);
};
P.pgHouse = function () {
	var u = this.ui, d = this.d, n = d.houses.length;
	if (u.hmSel >= n) u.hmSel = 0;
	this.text(2, 13, 'Now: ' + d.houses[d.house], 1);
	var first = u.hmSel >= 3 ? u.hmSel - 2 : 0;
	for (var i = first; i < n && i < first + 3; i++) {
		var y = 23 + (i - first) * 9, sel = i === u.hmSel;
		if (sel) this.rectFill(0, y - 1, CONTENT_R + 1, y + 7, 1);
		this.text(3, y, (i === d.house ? '*' : ' ') + ' ' + d.houses[i], sel ? 0 : 1);
	}
	this.text(2, 51, u.hmMsg || 'enter: set', 1);
};
P.pgFactory = function () {
	var u = this.ui;
	if (this.st.factoryActive) {
		this.text(2, 18, 'Factory reset done', 1);
		this.text(2, 30, 'old: backup/f' + this.st.factoryN, 1);
		this.text(2, 42, 'Restarting...', 1);
		return;
	}
	if (u.facHoldAt) {
		var el = this.t - u.facHoldAt, left = el < FACTORY_HOLD_MS ? Math.floor((FACTORY_HOLD_MS - el + 999) / 1000) : 0;
		this.text(2, 20, 'Resetting in ' + left + '...', 1);
		this.rect(2, 32, CONTENT_R, 40);
		var w = el >= FACTORY_HOLD_MS ? CONTENT_R - 4 : Math.floor((CONTENT_R - 4) * el / FACTORY_HOLD_MS);
		if (w) this.rectFill(4, 34, 4 + w - 1, 38, 1);
		this.text(2, 50, 'release: cancel', 1);
		return;
	}
	this.text(2, 13, 'Resets ALL settings', 1);
	this.text(2, 22, 'config, WiFi, MQTT,', 1);
	this.text(2, 31, 'colors, error log', 1);
	this.text(2, 40, 'Unit ID ' + this.d.unit + ' is kept', 1);
	this.text(2, 49, u.facMsg || 'hold enter 5 s', 1);
	this.text(2, 57, 'up/down: back', 1);
};
P.pgSoon = function () {
	var s = this.ui.soon, msg = s === M_DEV ? 'no devices' : s === M_SENS ? 'no sensors' : s === M_MTR ? 'no meters' : s === M_BMS ? 'no batteries' : 'empty';
	this.text(Math.floor((CONTENT_R - this.strW(msg)) / 2), 28, msg, 1);
	this.text(2, 55, 'hold enter: back', 1);
};
P.ambTextR = function (y, s, m) { var w = this.strW(s); this.text(w < CONTENT_R + 1 ? CONTENT_R + 1 - w : 0, y, s, m); };
P.pgAmbient = function () {
	var u = this.ui, c = this.d.amb, labels = ['Preset', 'R', 'G', 'B'], bx0 = 17, bx1 = 81, s;
	for (var r = 0; r < 4; r++) {
		var y = ROW_Y(r), ed = u.ambEdit === r, m = ed ? 0 : 1;
		if (ed) this.rectFill(0, y - 1, CONTENT_R + 1, y + 7, 1);
		else if (u.ambRow === r && u.ambEdit < 0) this.text(2, y, '~', 1);
		this.text(9, y, labels[r], m);
		if (r === 0) { var p = this.presetFind(c), n = p >= 0 ? PRESETS[p][0] : 'custom'; s = ed ? '<' + n + '>' : n; }
		else {
			var v = c[r - 1];
			this.hline(bx0, y, bx1 - bx0 + 1, m);
			this.hline(bx0, y + 6, bx1 - bx0 + 1, m);
			for (var k = 1; k < 6; k++) { this.ps(bx0, y + k, m); this.ps(bx1, y + k, m); }
			var fw = Math.floor(((bx1 - bx0 - 3) * v + 127) / 255);
			if (fw) this.rectFill(bx0 + 2, y + 2, bx0 + 1 + fw, y + 4, m);
			s = ed ? '<' + v + '>' : String(v);
		}
		this.ambTextR(y, s, m);
	}
	this.text(9, ROW_Y(4), 'Now', 1);
	this.ambTextR(ROW_Y(4), this.errAlarm() ? 'red: error' : 'ambient', 1);
	var sd = this.st.sdState;
	var stt = sd === 'ok' ? 'saved' : sd === 'wait' ? 'saving' : sd === 'fail' ? 'SD error' : sd === 'nosd' ? 'no SD' : 'default';
	this.text(2, 57, u.ambEdit >= 0 ? 'enter: done' : 'enter: edit', 1);
	this.ambTextR(57, stt, 1);
};
P.pgNet = function () {
	var d = this.d, st = this.st, ap = st.espMode === 'ap';
	if (!this.netFresh()) { this.row(0, 'Link', NA); this.row(1, 'IP', NA); this.row(2, 'Gateway', NA); this.row(3, 'SSID', NA); }
	else {
		if (st.espMode === 'sta') this.row(0, 'Link', 'WiFi ' + d.rssi + ' dBm');
		else if (ap) this.row(0, 'Link', 'setup portal');
		else this.row(0, 'Link', 'down');
		this.row(1, 'IP', st.espMode === 'sta' ? d.ip : ap ? d.apIp : '-');
		this.row(2, 'Gateway', st.espMode === 'sta' ? d.gw : '-');
		this.row(3, 'SSID', fit(ap ? d.apSsid : st.espMode === 'sta' ? d.ssid : '-', 14));
	}
	var h = d.host;
	if (h.length > 15 && h.indexOf('.local') >= 0) h = h.substr(0, h.indexOf('.local'));
	this.row(4, 'Host', fit(h, 15));
};
P.pgMqtt = function () {
	var d = this.d, st = this.st;
	if (!this.netFresh()) { this.row(0, 'Status', NA); return; }
	this.row(0, 'Status', this.mqttOk() ? 'connected' : 'down');
	this.row(1, 'Server', fit(d.mqttServer, 13));
	this.row(2, 'Port', d.mqttPort + (d.mqttTls ? ' TLS' : ''));
	this.row(3, 'User', fit(d.mqttUser || '-', 14));
	this.row(4, 'Topic', fit(d.mqttTopic, 14));
	st = 0;
};
P.pgStorage = function () {
	var d = this.d, st = this.st;
	if (st.sdMounted) this.row(0, 'SD free', d.sdFree + '/' + d.sdTotal + ' MB');
	else this.row(0, 'SD card', 'missing');
	this.row(1, 'Name', fit(d.cfgName, 14) || NA);
	this.row(2, 'Config', st.cfgSrc + ' 0 err');
	this.row(3, 'Cfg used', d.cfgCap + ' ' + d.cfgCapPct + '%' + (d.cfgCapPct >= 90 ? '!' : ''));
	this.row(4, 'Flash', 'OK');
};
P.pgBuses = function () {
	var d = this.d, ok = this.io[1].chipOk;
	this.row(0, 'I2C m/p/x', d.i2c[0] + '/' + d.i2c[1] + '/' + (ok ? d.i2c[2] : 0) + ' dev');
	this.row(1, 'EXTIO', (ok ? '0' : '-') + ' - - -');
	var okc = d.sensors.filter(function (s) { return s.state === 'ok'; }).length;
	this.row(2, '1-Wire', okc + '/' + d.sensors.length + ' ok');
	this.row(3, 'RS485', d.meters.length + '/' + d.meters.length + ' ok 4%');
	if (!d.units) this.row(4, 'CAN', 'off');
	else this.row(4, 'CAN', d.canKbps + 'k ok ' + (d.peers.length * 2) + '/s');
};
P.uptime = function () { return Math.floor((this.t - this.bootT) / 1000) + this.uptime0; };
P.pgSystem = function () {
	var d = this.d, up = this.uptime();
	this.row(0, 'CORE FW', d.stmFw);
	this.row(1, 'LINK FW', fit(d.espFw, 14));
	this.row(2, 'SN', d.sn);
	this.row(3, 'HW ' + d.hw, (d.wdg ? 'watchdog' : this.resetCause) + (this.warm || d.wdg ? ' warm' : ''));
	this.row(4, 'Uptime', pad2(Math.floor(up / 3600)) + ':' + pad2(Math.floor(up / 60) % 60) + ':' + pad2(up % 60));
};
P.pgChip = function () {
	var d = this.d, a = Math.abs(d.cpuT);
	function volt(mv) { var c = Math.floor((mv + 5) / 10); return Math.floor(c / 100) + '.' + pad2(c % 100); }
	this.row(0, 'CPU temp', Math.floor(a / 10) + '.' + (a % 10) + 'C');
	this.row(1, 'Supply', volt(d.vdd) + 'V');
	this.row(2, 'Gnd fuse', this.st.fuseBlown ? 'BLOWN ' + d.fuseBlownMv + 'mV' : 'ok ' + d.fuseMv + 'mV');
	this.row(3, 'EXTIO', this.extioLocked() ? 'LOCKED' : 'ok');
	this.row(4, 'Limit', d.tempMax + 'C ' + volt(d.vddMin * 10) + 'V');
};
P.pgRestarts = function () {
	var w = this.d.wdg;
	this.row(0, 'Last', w.kind + (w.warm ? ' (warm)' : ''));
	this.row(1, 'Task', w.task);
	this.row(2, 'When', w.when || '--');
	this.row(3, 'Count', 'wdg ' + w.nwdg + ' crash ' + w.ncrash);
};
P.codeLeft = function () { return Math.floor((this.st.codeExp - this.t) / 1000); };
P.codeVisible = function () { return !this.ui.codeHidden && this.st.codeExp > this.t && this.codeLeft() >= 0; };
P.pgCode = function () {
	var c = this.st.code, left = this.codeLeft();
	this.font = 1;
	var s = c.substr(0, 3) + ' ' + c.substr(3), w = this.strW(s);
	this.text(w < CONTENT_R ? Math.floor((CONTENT_R - w) / 2) : 0, 22, s, 1);
	this.font = 0;
	s = 'valid ' + Math.floor(left / 60) + ':' + pad2(left % 60);
	this.text(Math.floor((CONTENT_R - this.strW(s)) / 2), 46, s, 1);
	this.text(2, 56, 'any key: hide', 1);
};
P.identLeft = function () {
	var st = this.st;
	if (!st.identMs) return 0;
	var e = this.t - st.identAt;
	if (e >= st.identMs) { st.identMs = 0; return 0; }
	return Math.floor((st.identMs - e + 999) / 1000);
};
P.pgIdent = function (left) {
	this.font = 1;
	var s = 'Unit ' + this.d.unit, w = this.strW(s);
	this.text(w < CONTENT_R ? Math.floor((CONTENT_R - w) / 2) : 0, 22, s, 1);
	this.font = 0;
	s = left + ' s';
	this.text(Math.floor((CONTENT_R - this.strW(s)) / 2), 46, s, 1);
	this.text(2, 56, 'any key: stop', 1);
};
P.portal = function () { return this.st.espMode === 'ap'; };
P.pgWifi = function () {
	var d = this.d;
	if (this.portal()) {
		this.text(2, 13, 'Connect to WiFi:', 1);
		this.text(2, 23, fit(d.apSsid, 19), 1);
		this.text(2, 35, 'open ' + d.apIp, 1);
		this.text(2, 55, 'hold enter: back', 1);
		return;
	}
	if (this.ui.wifiReq) {
		this.text(2, 24, 'LINK restarting...', 1);
		this.text(2, 34, 'setup portal opens', 1);
		this.text(2, 55, 'hold enter: back', 1);
		return;
	}
	this.text(2, 15, 'Open WiFi setup?', 1);
	this.text(2, 25, 'LINK restarts, then', 1);
	this.text(2, 34, 'opens its own WiFi', 1);
	this.text(2, 46, 'enter: open', 1);
	this.text(2, 55, 'hold enter: back', 1);
};
P.pgErrors = function () {
	var total = this.errCount();
	this.rect(1, 12, CONTENT_R, 62);
	if (!total) { this.text(8, 33, 'No errors', 1); return; }
	this.rectFill(5, 15, 12, 26, 1);
	this.rectFill(8, 17, 9, 22, 0);
	this.rectFill(8, 24, 9, 24, 0);
	var rows = total > 4 ? 3 : total;
	for (var n = 0; n < rows; n++) {
		var s = this.errLine(n);
		if (!s) break;
		this.text(15, 15 + n * 9, this.fitW(s, CONTENT_R - 18), 1);
	}
	if (total > 4) this.text(15, 15 + 3 * 9, ' +' + (total - 3) + ' more', 1);
	this.text(17, 53, this.errUnacked() ? 'hold enter: ack' : 'all acknowledged', 1);
};

P.pageTitle = function (p) {
	var total;
	switch (p.type) {
		case P_HOME: return 'Unit ' + this.d.unit;
		case P_IO: return 'IO ' + (p.arg === 0 ? 'main' : this.io[p.arg].name);
		case P_RIO: return 'U' + (p.arg >> 3) + ' IO main';
		case P_UNITS: total = Math.ceil(this.unitsShown().length / UNITS_PER_PAGE); return total > 1 ? 'Units ' + (p.arg + 1) + '/' + total : 'Units';
		case P_NET: return 'Network';
		case P_MQTT: return 'MQTT';
		case P_STORAGE: return 'Storage';
		case P_BUSES: return 'Buses';
		case P_SYSTEM: return 'System';
		case P_CHIP: return 'Chip';
		case P_RESTARTS: return 'Restarts';
		default: return 'Errors';
	}
};
P.detTitle = function (title) {		// "3/12 name", shortened so the status tokens fit
	var st = this.tokens(), room = HEADER_W - 6 - (st ? this.strW(st) : 0);
	while (title.length > 4 && this.strW(title) > room) title = title.substr(0, title.length - 1);
	return title;
};

P.drawPage = function () {
	var u = this.ui, d = this.d, p = u.pages[u.view >= 0 ? u.count + u.view : u.cur], il, it;
	this.clear(); this.ver++;
	this.font = 0;
	if (this.codeVisible()) { this.header('Web sign-in'); this.pgCode(); return; }
	if ((il = this.identLeft())) { this.header('Identify'); this.pgIdent(il); return; }
	if (u.det >= 0) { this.header(this.detTitle((u.det + 1) + '/' + d.devices.length + ' ' + d.devices[u.det].name)); this.nav(u.det, d.devices.length); this.pgDetail(); return; }
	if (u.sdet >= 0) { this.header(this.detTitle((u.sdet + 1) + '/' + this.tempCount() + ' ' + d.sensors[u.sdet].name)); this.nav(u.sdet, this.tempCount()); this.pgSensor(); return; }
	if (u.mdet >= 0) { this.header(this.detTitle((u.mdet + 1) + '/' + d.meters.length + ' ' + d.meters[u.mdet].name)); this.nav(u.mdet, d.meters.length); this.pgMdetail(); return; }
	if (u.bdet >= 0) { this.header(this.detTitle((u.bdet + 1) + '/' + d.bms.length + ' ' + d.bms[u.bdet].name)); this.nav(u.bdet, d.bms.length); this.pgBdetail(); return; }
	if (u.soon === M_DIP) { this.header('ExtiO ' + u.dipId + ' DIP'); this.nav(u.dipId, 4); this.pgDip(); return; }
	if (u.soon >= 0) {
		this.header(u.soon === M_AMB ? 'Ambient' : MENU[u.soon]);
		it = this.grpList(u.menuGrp); this.nav(this.menuPos(it), it.length);
		if (u.soon === M_RESTART) this.pgRestart();
		else if (u.soon === M_AMB) this.pgAmbient();
		else if (u.soon === M_UNIT) this.pgUnitid();
		else if (u.soon === M_HOUSE) this.pgHouse();
		else if (u.soon === M_FAC) this.pgFactory();
		else if (u.soon === M_WIFI) this.pgWifi();
		else if (u.soon === M_SCAN) this.pgScan();
		else this.pgSoon();
		return;
	}
	if (u.lst >= 0) { this.header(MENU[u.lst]); this.nav(u.lstSel[u.lst], this.listCount(u.lst)); this.pgList(); return; }
	if (u.menuOn && u.view < 0) {
		if (u.menuIn) { it = this.grpList(u.menuGrp); this.header(GRPS[u.menuGrp][0]); this.nav(this.menuPos(it), it.length); this.pgMenu(); }
		else { this.header('Menu'); this.nav(u.menuGrp, GRPS.length); this.pgGroups(); }
		return;
	}
	this.header(this.pageTitle(p));
	if (u.view >= 0) this.nav(u.view, u.pages.length - u.count); else this.nav(u.cur, u.count);
	switch (p.type) {
		case P_HOME: this.pgHome(); break;
		case P_IO: this.pgIo(p.arg); break;
		case P_RIO: this.pgRio(p.arg); break;
		case P_UNITS: this.pgUnits(p.arg); break;
		case P_NET: this.pgNet(); break;
		case P_MQTT: this.pgMqtt(); break;
		case P_STORAGE: this.pgStorage(); break;
		case P_BUSES: this.pgBuses(); break;
		case P_SYSTEM: this.pgSystem(); break;
		case P_CHIP: this.pgChip(); break;
		case P_RESTARTS: this.pgRestarts(); break;
		default: this.pgErrors(); break;
	}
};

/* ----- screen saver ----- */
P.rand16 = function () { var u = this.ui; u.rnd = (Math.imul(u.rnd, 1103515245) + 12345) >>> 0; return (u.rnd >>> 16) & 0xFFFF; };
/* sunrise / sunset of the demo house (about 47.5 N, minutes from midnight, summer time from the browser clock) */
P.sunDay = function (tm) {
	var n = Math.floor(275 * tm.mo / 9) - (tm.mo > 2 ? 2 : 0) + tm.dd - 30, r = Math.PI / 180, b = 2 * Math.PI * (n - 81) / 364;
	var dec = 23.45 * Math.sin(b) * r, lat = 47.5 * r, eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
	var half = Math.acos((Math.sin(-0.833 * r) - Math.sin(lat) * Math.sin(dec)) / (Math.cos(lat) * Math.cos(dec))) / r * 4;
	var y = new Date().getFullYear(), o = function (m) { return new Date(y, m, 15).getTimezoneOffset(); };
	var dst = Math.max(o(0), o(6)) - new Date(y, tm.mo - 1, tm.dd, 12).getTimezoneOffset(), noon = 704 - eot + dst;
	return { rise: Math.round(noon - half), set: Math.round(noon + half) };
};
P.saverSun = function (tm, day, date) {
	function dx(i) { return i <= 32 ? -Math.floor((SUN_RX * SIN_Q[32 - i] + 128) / 256) : Math.floor((SUN_RX * SIN_Q[i - 32] + 128) / 256); }
	function dy(i) { return Math.floor((SUN_RY * SIN_Q[i <= 32 ? i : 64 - i] + 128) / 256); }
	function hm(v) { return pad2(Math.floor(v / 60)) + ':' + pad2(v % 60); }
	var u = this.ui, now = tm.h * 60 + tm.m, len = day.set - day.rise, el = now - day.rise, night = now < day.rise || now >= day.set;
	var cx = u.sunX + Math.floor(SUN_W / 2), hy = u.sunY + 45, i, j;
	if (night) { len = 1440 - len; el = now - day.set; if (el < 0) el += 1440; }
	for (i = 2; i <= 62; i += 2) this.box(cx + dx(i), hy - dy(i), 1, 1);
	this.box(u.sunX, hy, SUN_W, 1);
	var k = Math.floor(el * 64 / len), x = cx + dx(k), y = hy - dy(k);
	for (j = -7; j <= 7; j++) for (i = -7; i <= 7; i++) {
		var r2 = i * i + j * j, ai = Math.abs(i), aj = Math.abs(j), on;
		if (night) on = r2 <= 27 && (i - 3) * (i - 3) + (j + 1) * (j + 1) > 20;
		else on = r2 <= 17 || ((i === 0 || j === 0) && ai + aj >= 6) || (ai === aj && ai === 5);
		if (y + j >= hy) continue;
		if (on) this.ps(x + i, y + j, 1); else if (r2 <= 36) this.ps(x + i, y + j, 0);
	}
	var tx = cx - 23, ty = u.sunY + 19, a, b;
	this.seg72(tx, ty, 9, 15, 2, 11, tm.h);
	if (!(tm.s & 1)) { this.box(tx + 22, ty + 4, 2, 2); this.box(tx + 22, ty + 10, 2, 2); }
	this.seg72(tx + 26, ty, 9, 15, 2, 11, tm.m);
	this.font = 0;
	this.text(cx - Math.floor((this.strW(date) - 1) / 2), u.sunY + 36, date, 1);
	a = hm(night ? day.set : day.rise); b = hm(night ? day.rise : day.set);
	this.text(u.sunX, u.sunY + 48, a, 1);
	this.text(u.sunX + SUN_W - (this.strW(b) - 1), u.sunY + 48, b, 1);
};
P.drawSaver = function () {
	var u = this.ui, tm = this.timeNow();
	if (this.t - u.tMove >= SAVER_MOVE_MS) {
		u.tMove = this.t;
		if (!this.frozen) {
			u.clockX = this.rand16() % (W - SAVER_CLOCK_W + 1); u.clockY = this.rand16() % (H - SAVER_CLOCK_H + 1);
			if (u.sunX + u.sunDx < 0 || u.sunX + u.sunDx > W - SUN_W) u.sunDx = -u.sunDx;
			if (u.sunY + u.sunDy < 0 || u.sunY + u.sunDy > H - SUN_H) u.sunDy = -u.sunDy;
			u.sunX += u.sunDx; u.sunY += u.sunDy;
		}
	}
	this.clear(); this.ver++;
	if (tm.ok) {
		this.saverSun(tm, this.sunDay(tm), (tm.wday >= 1 && tm.wday <= 7 ? WD[tm.wday - 1] : '') + ' ' + pad2(tm.mo) + '-' + pad2(tm.dd));
		return;
	}
	var x = u.clockX + (SAVER_CLOCK_W - 46) / 2;			// no exact time: the small wandering clock
	this.seg72(x, u.clockY, 9, 15, 2, 11, 0xFF);
	this.box(x + 22, u.clockY + 4, 2, 2); this.box(x + 22, u.clockY + 10, 2, 2);
	this.seg72(x + 26, u.clockY, 9, 15, 2, 11, 0xFF);
};
P.drawFwupd = function () {
	var lines = ['Firmware update', 'via web', 'do not power off'], ys = [14, 30, 44];
	this.clear(); this.ver++; this.font = 0;
	for (var i = 0; i < 3; i++) { var w = this.strW(lines[i]); this.text(w < 128 ? Math.floor((128 - w) / 2) : 0, ys[i], lines[i], 1); }
	this.rect(0, 0, 127, 63);
};

P.wake = function () {
	var u = this.ui;
	u.scr = 0; u.displayOn = 1; u.lastInput = this.t; u.dirty = 1;
};
P.menuClose = function () {
	var u = this.ui;
	u.menuOn = 0; u.soon = -1; u.view = -1; u.lst = -1; u.det = u.sdet = u.mdet = u.bdet = -1; u.ambEdit = -1; u.facHoldAt = 0;
};

/* ----- buttons -> UI (handle_buttons) ----- */
P.facTick = function () {
	var u = this.ui;
	if (!u.facHoldAt) return;
	if (this.t - u.facDraw >= 200) { u.facDraw = this.t; u.dirty = 1; }
	if (!this.rawEnter()) { u.facHoldAt = 0; return; }
	if (this.t - u.facHoldAt < FACTORY_HOLD_MS) return;
	u.facHoldAt = 0;
	if (!this.st.sdMounted) { u.facMsg = 'no SD card: not reset'; return; }
	this.st.factoryActive = true;							// simulation: nothing is erased, the demo boots again
	this.st.factoryN++;
	this.st.factoryAt = this.t + FACTORY_RESET_MS;
	u.facMsg = null;
};
P.ambButton = function (ev) {
	var u = this.ui, d = this.d;
	if (u.ambEdit < 0) {
		if (ev.id === BTN_UP && ev.type !== EV_LONG) { u.ambRow = u.ambRow === 0 ? 3 : u.ambRow - 1; return 1; }
		if (ev.id === BTN_DOWN && ev.type !== EV_LONG) { u.ambRow = (u.ambRow + 1) % 4; return 1; }
		if (ev.id === BTN_ENTER && ev.type === EV_SHORT) { u.ambEdit = u.ambRow; return 1; }
		return 0;
	}
	if (ev.id === BTN_ENTER) { u.ambEdit = -1; return 1; }
	var c = d.amb.slice(), up = ev.id === BTN_UP;
	if (u.ambEdit === 0) {
		if (ev.type === EV_LONG) return 1;
		var p = this.presetFind(c), n = PRESETS.length;
		if (p < 0) p = up ? n - 1 : 0;
		else p = up ? (p === 0 ? n - 1 : p - 1) : (p + 1) % n;
		c = [PRESETS[p][1], PRESETS[p][2], PRESETS[p][3]];
	}
	else {
		var step = ev.type === EV_SHORT ? 1 : 5, v = c[u.ambEdit - 1] + (up ? step : -step);
		c[u.ambEdit - 1] = Math.max(0, Math.min(255, v));
	}
	d.amb = c;
	this.st.sdState = 'wait';
	this.st.ambSaveAt = this.t + 2000;
	return 1;
};
P.uidButton = function (ev) {
	var u = this.ui, d = this.d;
	if (u.uidConfirm) {
		if (ev.id === BTN_ENTER && ev.type === EV_LONG) { u.uidConfirm = 0; return 1; }
		if (ev.id === BTN_ENTER && ev.type === EV_SHORT) {
			d.unit = u.uidSel;									// simulation only
			u.uidMsg = 'saved, link restarts';
			u.uidConfirm = 0;
			return 1;
		}
		return 1;
	}
	if (ev.id === BTN_UP && ev.type !== EV_LONG) { u.uidSel = u.uidSel === 0 ? 7 : u.uidSel - 1; u.uidMsg = null; return 1; }
	if (ev.id === BTN_DOWN && ev.type !== EV_LONG) { u.uidSel = (u.uidSel + 1) % 8; u.uidMsg = null; return 1; }
	if (ev.id === BTN_ENTER && ev.type === EV_SHORT) {
		if (u.uidSel === d.unit && !d.unitAuto) { u.uidMsg = 'already this ID'; return 1; }
		u.uidCount = this.ownAddrCount();
		u.uidConfirm = 1;
		return 1;
	}
	return 0;
};
P.hmButton = function (ev) {
	var u = this.ui, d = this.d, n = d.houses.length;
	if (ev.id === BTN_UP && ev.type !== EV_LONG) { u.hmSel = u.hmSel === 0 ? n - 1 : u.hmSel - 1; u.hmMsg = null; return 1; }
	if (ev.id === BTN_DOWN && ev.type !== EV_LONG) { u.hmSel = (u.hmSel + 1) % n; u.hmMsg = null; return 1; }
	if (ev.id === BTN_ENTER && ev.type === EV_SHORT) {
		if (u.hmSel === d.house) { u.hmMsg = 'already active'; return 1; }
		d.house = u.hmSel;
		u.hmMsg = 'mode set';
		return 1;
	}
	return 0;
};
P.facButton = function (ev) {
	var u = this.ui;
	if (this.st.factoryActive) return 1;
	if (ev.id === BTN_UP || ev.id === BTN_DOWN) { if (u.facHoldAt) u.facHoldAt = 0; else u.soon = -1; return 1; }
	if (ev.id === BTN_ENTER && ev.type === EV_LONG) { u.facHoldAt = this.t || 1; u.facMsg = null; }
	return 1;
};
P.wifiOpen = function () {							// ESP:DO PORTAL -> the ESP restarts, then opens its setup portal
	var st = this.st;
	st.espMode = 'restart'; st.mqttUp = false;
	this.after(5000, function () { if (this.st.espMode === 'restart') this.st.espMode = 'ap'; });
};

P.handleButtons = function () {
	var u = this.ui, d = this.d, ev;
	this.facTick();
	while ((ev = this.q.shift())) {
		u.lastInput = this.t; u.dirty = 1;
		if (u.scr !== 0) { this.wake(); continue; }
		if (this.codeVisible()) { u.codeHidden = 1; continue; }
		if (this.identLeft()) { this.st.identMs = 0; u.dirty = 1; continue; }
		this.buildPages();
		var isUp = ev.id === BTN_UP && ev.type !== EV_LONG, isDown = ev.id === BTN_DOWN && ev.type !== EV_LONG;
		var eShort = ev.id === BTN_ENTER && ev.type === EV_SHORT, eLong = ev.id === BTN_ENTER && ev.type === EV_LONG, n;
		if (u.bdet >= 0) {
			n = d.bms.length;
			if (isUp) { u.bdet = u.bdet === 0 ? n - 1 : u.bdet - 1; u.bdetSub = 0; }
			else if (isDown) { u.bdet = (u.bdet + 1) % n; u.bdetSub = 0; }
			else if (eShort) u.bdetSub = (u.bdetSub + 1) % 3;
			else if (eLong) { u.lstSel[M_BMS] = u.bdet; u.bdet = -1; }
			continue;
		}
		if (u.mdet >= 0) {
			n = d.meters.length;
			if (isUp) { u.mdet = u.mdet === 0 ? n - 1 : u.mdet - 1; u.mdetSub = 0; }
			else if (isDown) { u.mdet = (u.mdet + 1) % n; u.mdetSub = 0; }
			else if (eShort) u.mdetSub = (u.mdetSub + 1) % this.mdetSubCount(d.meters[u.mdet]);
			else if (eLong) { u.lstSel[M_MTR] = u.mdet; u.mdet = -1; }
			continue;
		}
		if (u.sdet >= 0) {
			n = this.tempCount();
			if (isUp) { u.sdet = u.sdet === 0 ? n - 1 : u.sdet - 1; u.sdetSub = 0; }
			else if (isDown) { u.sdet = (u.sdet + 1) % n; u.sdetSub = 0; }
			else if (eShort) u.sdetSub = (u.sdetSub + 1) % 2;
			else if (eLong) { u.lstSel[M_SENS] = u.sdet; u.sdet = -1; }
			continue;
		}
		if (u.det >= 0) {
			n = d.devices.length;
			if (isUp) { u.det = u.det === 0 ? n - 1 : u.det - 1; u.detSub = 0; }
			else if (isDown) { u.det = (u.det + 1) % n; u.detSub = 0; }
			else if (eShort) u.detSub = (u.detSub + 1) % this.detSubCount(d.devices[u.det]);
			else if (eLong) { u.lstSel[M_DEV] = u.det; u.det = -1; }
			continue;
		}
		if (u.soon >= 0) {
			if (u.restartAt) continue;
			if (u.soon === M_AMB && this.ambButton(ev)) continue;
			if (u.soon === M_UNIT && this.uidButton(ev)) continue;
			if (u.soon === M_HOUSE && this.hmButton(ev)) continue;
			if (u.soon === M_FAC && this.facButton(ev)) continue;
			if (eLong) { if (u.soon === M_WIFI && this.portal()) this.st.portalBackAt = this.t + 10000; u.soon = -1; }
			else if (u.soon === M_WIFI && eShort && !u.wifiReq && !this.portal()) { this.wifiOpen(); u.wifiReq = 1; }
			else if (u.soon === M_SCAN && eShort && !this.st.scanning) {
				u.scanSeen = this.st.scanSerial; u.scanAsked = 1;
				this.st.scanning = this.t + 1500;				// ~30 ms / sensor on the real bus; longer here so it is visible
			}
			else if (u.soon === M_RESTART && eShort) u.restartAt = this.t + RESTART_DELAY_MS;
			else if (u.soon === M_DIP && isUp) u.dipId = u.dipId === 0 ? 3 : u.dipId - 1;
			else if (u.soon === M_DIP && isDown) u.dipId = (u.dipId + 1) % 4;
			continue;
		}
		if (u.view >= 0) {								// a page of the Status group
			n = u.pages.length - u.count;
			if (isUp) u.view = u.view === 0 ? n - 1 : u.view - 1;
			else if (isDown) u.view = (u.view + 1) % n;
			else if (eLong) { var ty = u.pages[u.count + u.view].type; u.menuSel = M_NET + (ty === P_RIO ? P_UNITS : ty) - P_NET; u.view = -1; }
			continue;
		}
		if (u.lst >= 0) {								// a list: devices / sensors / meters / batteries
			n = this.listCount(u.lst);
			var sl = u.lstSel[u.lst];
			if (isUp) u.lstSel[u.lst] = sl === 0 ? n - 1 : sl - 1;
			else if (isDown) u.lstSel[u.lst] = (sl + 1) % n;
			else if (eLong) u.lst = -1;
			else if (eShort) {
				if (u.lst === M_DEV) { u.det = sl; u.detSub = 0; }
				else if (u.lst === M_SENS) { u.sdet = sl; u.sdetSub = 0; }
				else if (u.lst === M_MTR) { u.mdet = sl; u.mdetSub = 0; }
				else { u.bdet = sl; u.bdetSub = 0; }
			}
			continue;
		}
		var it, pos;
		if (u.menuOn && !u.menuIn) {					// the four groups
			if (isUp) u.menuGrp = u.menuGrp === 0 ? GRPS.length - 1 : u.menuGrp - 1;
			else if (isDown) u.menuGrp = (u.menuGrp + 1) % GRPS.length;
			else if (eLong) u.menuOn = 0;
			else if (eShort) { it = this.grpList(u.menuGrp); u.menuSel = it[this.menuPos(it)]; u.menuIn = 1; }
			continue;
		}
		if (u.menuOn) {									// the items of one group
			it = this.grpList(u.menuGrp); n = it.length; pos = this.menuPos(it);
			if (isUp) u.menuSel = it[pos === 0 ? n - 1 : pos - 1];
			else if (isDown) u.menuSel = it[(pos + 1) % n];
			else if (eLong) u.menuIn = 0;
			else if (eShort) {
				if (u.menuSel <= M_BMS && u.menuSel !== M_SCAN && this.listCount(u.menuSel)) u.lst = u.menuSel;
				else if (u.menuSel >= M_NET && u.menuSel <= M_RESTARTS) {
					for (var i = u.count; i < u.pages.length; i++) if (u.pages[i].type === P_NET + u.menuSel - M_NET) { u.view = i - u.count; break; }
				}
				else {
					u.soon = u.menuSel; u.ambRow = 0; u.ambEdit = -1; u.wifiReq = 0; u.scanAsked = 0;
					u.uidSel = d.unit; u.uidConfirm = 0; u.uidMsg = null; u.hmSel = d.house; u.hmMsg = null; u.facHoldAt = 0; u.facMsg = null;
				}
			}
			continue;
		}
		var pt = u.pages[u.cur].type;
		if (eShort) {
			if (pt === P_ERRORS) continue;
			u.menuOn = 1; u.menuIn = 0;
		}
		else if (isUp) u.cur = u.cur === 0 ? u.count - 1 : u.cur - 1;
		else if (isDown) u.cur = (u.cur + 1) % u.count;
		else if (eLong) { if (pt === P_ERRORS) this.errAckAll(); else u.cur = 0; }
	}
};

P.oledService = function () {
	var u = this.ui, st = this.st;
	this.handleButtons();
	if (u.restartAt && this.t >= u.restartAt) { this.resetCause = 'software'; this.warm = true; this.startMcu(true); return; }
	if (this.errSerial !== u.lastErr && this.errAlarm() && (u.scr !== 0 || this.jumpOnError)) {		// new ERROR: wakes a sleeping screen (and, with jumpOnError, leaves any page)
		this.menuClose(); this.wake(); this.buildPages();
		for (var i = 0; i < u.pages.length; i++) if (u.pages[i].type === P_ERRORS) u.cur = i;
	}
	u.lastErr = this.errSerial;
	if (st.codeSerial !== u.codeSeen) { u.codeSeen = st.codeSerial; u.codeHidden = 0; if (u.scr !== 0) this.wake(); u.dirty = 1; }
	if (this.codeVisible()) u.lastInput = this.t;
	if (st.identSerial !== u.identSeen) { u.identSeen = st.identSerial; if (u.scr !== 0) this.wake(); u.dirty = 1; }
	var il = this.identLeft();
	if (il) u.lastInput = this.t;
	if (il !== u.identPrev) { u.identPrev = il; u.dirty = 1; }
	var idle = this.t - u.lastInput;
	if (u.scr === 0 && idle > this.saverMs) { u.scr = 1; this.menuClose(); u.tMove = this.t - SAVER_MOVE_MS; u.dirty = 1; this.ver++; }
	if (u.scr === 1 && idle > this.offMs) { u.scr = 2; u.displayOn = 0; this.ver++; }
	if (u.scr === 2) return;
	if (u.scr === 1) {
		if (u.dirty || this.t - u.tRedraw >= SAVER_FRAME_MS) { u.dirty = 0; u.tRedraw = this.t; this.drawSaver(); }
		return;
	}
	if (u.dirty || this.t - u.tRedraw >= OLED_REDRAW_MS) { u.dirty = 0; u.tRedraw = this.t; this.buildPages(); this.drawPage(); }
};

/* ----- status LEDs (ui_status.c) + WS2812 ----- */
P.leds = function () {
	var t = this.t, st = this.st, u = this.ui, b = this.boot, amb = this.d.amb, i;
	var r = { led: [0, 0, 0, 0, 0, 0], level: 1, ws: [0, 0, 0], wsBright: 1 };
	if (st.fwupd) { r.ws = [0, 0, 255]; return r; }
	if (b) {
		var k = b.ledK / 100;
		r.led = [1, 1, 1, 1, 1, 1]; r.level = k;
		if (k <= 0) r.led = [0, 0, 0, 0, 0, 0];
		r.ws = [amb[0] * b.ledStep / 10, amb[1] * b.ledStep / 10, amb[2] * b.ledStep / 10];
		return r;
	}
	var run = Math.floor((t - this.bootT) / 763) & 1, err = this.errAlarm();
	if (err) { if (!st.tErr) st.tErr = t; var ph = (t - st.tErr) % 900; r.led[5] = (ph < 100 || (ph >= 200 && ph < 300)) ? 1 : 0; }
	else st.tErr = 0;
	var il = st.identMs && (t - st.identAt < st.identMs);
	if (il) {
		var kk = Math.floor((t - st.identAt) / 100) % 6;
		for (i = 0; i < 6; i++) r.led[i] = i === kk ? 1 : 0;
		r.ws = ((Math.floor((t - st.identAt) / 250) & 1) ? [0, 0, 0] : [0, 0, 255]);
		return r;
	}
	r.led[0] = run;
	var mq = this.mqttOk(), lost = (mq ? 0 : 1) | (this.io[1].present && !this.io[1].chipOk ? 2 : 0);	// lost connection = 3 bright flashes of 0.1 s, 0.8 s pause, all in step (dev149)
	if (!lost) st.tLost = 0; else if (!st.tLost) st.tLost = t;
	var lp = lost ? (t - st.tLost) % 1300 : 0, tri = lost && lp < 500 && lp % 200 < 100 ? 1 : 0;
	r.led[1] = mq ? 1 : tri;
	r.led[2] = st.sdMounted ? 1 : 0;
	r.led[3] = this.d.units ? ((t % 1000) < 940 ? 1 : 0) : 0;		// CAN OK: steady, short blip per heartbeat
	r.led[4] = !this.io[1].present ? 0 : this.io[1].chipOk ? 1 : tri;
	r.ws = err ? [255, 0, 0] : amb.slice();
	r.wsBright = u.scr === 0 ? 1 : 0.3;
	return r;
};

/* frame shown on the display right now: { fb, on, dim } */
P.visible = function () {
	if (this.st.fwupd) return { fb: this.fb, on: 1, dim: 0 };
	if (this.boot) return { fb: this.fb, on: 1, dim: 0 };
	return { fb: this.fb, on: this.ui.displayOn, dim: this.ui.scr === 1 };
};

/* ----- scenario hooks ----- */
P.inject = function (name) {
	var st = this.st, d = this.d;
	if (this.scen[name] && ['signin', 'identify'].indexOf(name) < 0) return;
	this.scen[name] = 1;
	switch (name) {
		case 'sd': this.after(4000, function () { if (this.scen.sd) { this.st.sdMounted = false; this.st.sdState = this.st.sdState === 'wait' ? 'nosd' : this.st.sdState; } }); break;
		case 'esp':
			st.espAlive = false; st.mqttUp = false;
			this.after(6000, function () { if (this.scen.esp) this.st.espDead = true; });
			break;
		case 'gnd': st.fuseBlown = true; break;
		case 'temp': this.after(2000, function () { if (this.scen.temp) { var s = this.d.sensors[2]; s.state = 'err'; s.err = 'no answer'; s.errors += 3; s.fail = 3; } }); break;
		case 'extio': this.after(1000, function () { if (this.scen.extio) { this.io[1].chipOk = 0; this.io[1].lostAt = this.t; } }); break;
		case 'signin': st.code = '123456'; st.codeExp = this.t + 300000; st.codeSerial++; break;
		case 'identify': st.identAt = this.t; st.identMs = 30000; st.identSerial++; break;
		case 'fwupdate': st.fwupd = true; this.drawFwupd(); break;
	}
	d = 0;
};
P.clearScen = function (name) {
	var st = this.st;
	if (!this.scen[name]) return;
	delete this.scen[name];
	switch (name) {
		case 'sd': this.after(3000, function () { if (!this.scen.sd) { this.st.sdMounted = true; } }); break;
		case 'esp':
			this.after(2000, function () {
				if (this.scen.esp) return;
				this.st.espAlive = true; this.st.espDead = false;
				this.after(2500, function () { if (this.st.espAlive) this.st.mqttUp = true; });
			});
			break;
		case 'gnd': st.fuseBlown = false; break;
		case 'temp': this.after(2000, function () { if (!this.scen.temp) { var s = this.d.sensors[2]; s.state = 'ok'; s.err = ''; s.fail = 0; } }); break;
		case 'extio': this.after(1000, function () { if (!this.scen.extio) this.io[1].chipOk = 1; }); break;
		case 'signin': st.codeExp = 0; break;
		case 'identify': st.identMs = 0; break;
		case 'fwupdate': st.fwupd = false; this.resetCause = 'software'; this.startMcu(true); break;
	}
};

/* ------------------------------------------------------------------- stills --- */

var STILL_DEFAULT_TIME = { ok: 1, h: 20, m: 7, s: 19, wday: 7, mo: 12, dd: 13 };

function tap(s, id) { s.press(id); s.run(80); s.release(id); s.run(60); }
function taps(s, id, n) { for (var i = 0; i < n; i++) tap(s, id); }
function menuItem(s, idx) {
	for (var g = 0; g < GRPS.length; g++) if (GRPS[g][1].indexOf(idx) >= 0) break;
	tap(s, BTN_ENTER); taps(s, BTN_DOWN, g); tap(s, BTN_ENTER);
	taps(s, BTN_DOWN, s.grpList(g).indexOf(idx)); tap(s, BTN_ENTER);
}
function group(s, g) { tap(s, BTN_ENTER); taps(s, BTN_DOWN, g); tap(s, BTN_ENTER); }
function toPage(s, type) {
	if (type >= P_NET && type <= P_RESTARTS) { menuItem(s, M_NET + type - P_NET); s.run(20); return; }
	for (var k = 0; k < 20; k++) { if (s.ui.pages[s.ui.cur].type === type) { s.run(20); return; } tap(s, BTN_DOWN); }
}

var STILL_DEFS = [
	['home', function () {}],
	['io', function (s) { toPage(s, P_IO); }],
	['devices', function (s) { menuItem(s, M_DEV); }],
	['sensors', function (s) { menuItem(s, M_SENS); }],
	['meters', function (s) { menuItem(s, M_MTR); }],
	['batteries', function (s) { menuItem(s, M_BMS); }],
	['bat', function (s) { menuItem(s, M_BMS); tap(s, BTN_ENTER); }],
	['network', function (s) { toPage(s, P_NET); }],
	['mqtt', function (s) { toPage(s, P_MQTT); }],
	['storage', function (s) { toPage(s, P_STORAGE); }],
	['storage_nosd', function (s) { s.inject('sd'); s.run(4500); toPage(s, P_STORAGE); }],
	['io_e0', function (s) { toPage(s, P_IO); tap(s, BTN_DOWN); }],
	['io_e0_lost', function (s) { s.inject('extio'); s.run(6000); toPage(s, P_IO); tap(s, BTN_DOWN); }],
	['chip_gnd', function (s) { s.inject('gnd'); s.run(3000); toPage(s, P_CHIP); }],
	['dip_1', function (s) { menuItem(s, M_DIP); tap(s, BTN_DOWN); }],
	['buses', function (s) { toPage(s, P_BUSES); }],
	['units', function (s) { toPage(s, P_UNITS); }, { units: true }],		// only shown with CAN units
	['system', function (s) { toPage(s, P_SYSTEM); }],
	['chip', function (s) { toPage(s, P_CHIP); }],
	['restarts', function (s) { toPage(s, P_RESTARTS); }, { wdg: { kind: 'watchdog', task: 'modbus', when: '12-13 19:42', nwdg: 1, ncrash: 0, warm: false } }],
	['errors_none', function (s) { toPage(s, P_ERRORS); }],
	['errors', function (s) {
		s.inject('temp'); s.run(2500); s.clearScen('temp'); s.run(2500 + s.clearHoldMs + 200);
		s.inject('sd'); s.run(4500); toPage(s, P_ERRORS);
	}],
	['menu', function (s) { tap(s, BTN_ENTER); }],
	['menu_house', function (s) { group(s, 0); }],
	['menu_devices', function (s) { group(s, 1); }],
	['menu_status', function (s) { group(s, 2); }],
	['menu_setup', function (s) { group(s, 3); }],
	['dev_detail', function (s) { menuItem(s, M_DEV); tap(s, BTN_ENTER); }],
	['sensors_detail', function (s) { menuItem(s, M_SENS); tap(s, BTN_ENTER); }],
	['sensor_scan', function (s) { menuItem(s, M_SCAN); }],
	['sensor_scan_run', function (s) { menuItem(s, M_SCAN); tap(s, BTN_ENTER); s.run(300); }],
	['sensor_scan_done', function (s) { menuItem(s, M_SCAN); tap(s, BTN_ENTER); s.run(2000); }],
	['sensor_scan_new', function (s) { menuItem(s, M_SCAN); tap(s, BTN_ENTER); s.run(2000); }, { newSensors: 1 }],
	['meter_detail', function (s) { menuItem(s, M_MTR); tap(s, BTN_ENTER); }],
	['bat_detail', function (s) { menuItem(s, M_BMS); taps(s, BTN_ENTER, 2); }],
	['dip', function (s) { menuItem(s, M_DIP); }],
	['ambient', function (s) { menuItem(s, M_AMB); }],
	['ambient_edit', function (s) { menuItem(s, M_AMB); taps(s, BTN_DOWN, 2); tap(s, BTN_ENTER); }],
	['unitid', function (s) { menuItem(s, M_UNIT); }],
	['unitid_confirm', function (s) { menuItem(s, M_UNIT); tap(s, BTN_DOWN); tap(s, BTN_ENTER); }],
	['house', function (s) { menuItem(s, M_HOUSE); }],
	['factory', function (s) { menuItem(s, M_FAC); }],
	['factory_hold', function (s) { menuItem(s, M_FAC); s.press(BTN_ENTER); s.run(2900); }],
	['factory_done', function (s) { menuItem(s, M_FAC); s.press(BTN_ENTER); s.run(5900); }],
	['wifi', function (s) { menuItem(s, M_WIFI); }],
	['wifi_open', function (s) { menuItem(s, M_WIFI); tap(s, BTN_ENTER); s.run(6000); }],
	['restart', function (s) { menuItem(s, M_RESTART); }],
	['signin', function (s) { s.inject('signin'); s.st.codeExp = s.t + 292500; s.run(400); }],
	['identify', function (s) { s.inject('identify'); s.run(400); }],
	['fwupdate', function (s) { s.inject('fwupdate'); s.run(50); }],
	['saver', function (s) { s.fixedTime.h = 13; s.fixedTime.m = 40; s.fixedTime.s = 20; s.run(s.saverMs + 600); }],
	['saver_night', function (s) { s.fixedTime.h = 20; s.fixedTime.m = 7; s.fixedTime.s = 20; s.run(s.saverMs + 600); }],
	['saver_clock', function (s) { s.fixedTime.ok = 0; s.run(s.saverMs + 600); }],
	['boot_logo', function (s) { s.run(5030); }, null, true],
	['boot_check', function (s) { s.run(5600 + 60 + 6 * 150 + 100); }, null, true]
];
var STILLS = STILL_DEFS.map(function (x) { return x[0]; });

function parseTime(spec) {
	var t = {}, k;
	for (k in STILL_DEFAULT_TIME) t[k] = STILL_DEFAULT_TIME[k];
	if (spec.time) { var a = String(spec.time).split(':'); t.h = +a[0]; t.m = +a[1]; t.s = +(a[2] || 0); }
	if (spec.date) { var b = String(spec.date).split('-'); t.mo = +b[0]; t.dd = +b[1]; }
	if (spec.wday) t.wday = +spec.wday;
	return t;
}

/* build a frozen simulator in the named state (driven through the same button / time logic) */
function stillSim(spec) {
	if (typeof spec === 'string') spec = { name: spec };
	spec = spec || {};
	var def = null;
	for (var i = 0; i < STILL_DEFS.length; i++) if (STILL_DEFS[i][0] === (spec.name || 'home')) def = STILL_DEFS[i];
	if (!def) throw new Error('AktOled: unknown still "' + spec.name + '"');
	var data = {}, k;
	if (def[2]) for (k in def[2]) data[k] = def[2][k];
	if (spec.data) for (k in spec.data) data[k] = spec.data[k];
	data.uptime0 = 187647;
	var s = new Sim({ frozen: true, fixedTime: parseTime(spec), boot: !!def[3], data: data, seed: 7 });
	s.run(def[3] ? 0 : 400);
	def[1](s);
	s.run(def[3] ? 0 : 20);
	return s;
}

/* ----------------------------------------------------------------- painting --- */

var C_BG = [3, 6, 11], C_UNLIT = [10, 19, 34], C_LIT = [63, 157, 255];
function rgb(c, k) { k = k == null ? 1 : k; return 'rgb(' + Math.round(c[0] * k) + ',' + Math.round(c[1] * k) + ',' + Math.round(c[2] * k) + ')'; }
function mix(a, b, k) { return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; }

/* dot-matrix look: every pixel a square with a small gap; unlit dots faintly visible */
function paintDots(ctx, vis, cw, ch, tex) {
	var dx = cw / W, dy = ch / H, x, y;
	ctx.fillStyle = rgb(C_BG);
	ctx.fillRect(0, 0, cw, ch);
	if (tex) {								// 3D texture: solid blocks, no gaps
		ctx.fillStyle = rgb(C_LIT);
		for (y = 0; y < H; y++) for (x = 0; x < W; x++) if (vis.on && vis.fb[y * W + x]) ctx.fillRect(x * dx, y * dy, dx, dy);
		return;
	}
	var gap = dx >= 3 ? Math.max(1, Math.round(dx * 0.17)) : 0;
	var lit = vis.dim ? mix(C_BG, C_LIT, vis.dim === true ? 0.42 : vis.dim) : C_LIT;
	for (var pass = 0; pass < 2; pass++) {
		if (pass === 0 && dx < 2.5) continue;
		ctx.fillStyle = rgb(pass ? lit : C_UNLIT);
		for (y = 0; y < H; y++) {
			var y0 = Math.round(y * dy), y1 = Math.round((y + 1) * dy) - gap;
			for (x = 0; x < W; x++) {
				var on = vis.on && vis.fb[y * W + x];
				if (pass ? !on : on) continue;
				var x0 = Math.round(x * dx), x1 = Math.round((x + 1) * dx) - gap;
				ctx.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
			}
		}
	}
}

function still(cv, spec) {
	if (typeof spec === 'string') spec = { name: spec };
	spec = spec || {};
	var s = stillSim(spec), sc = spec.scale || 4;
	cv = cv || document.createElement('canvas');
	cv.width = W * sc; cv.height = H * sc;
	var vis = s.visible();
	if (vis.dim) vis.dim = 0.75;				// a manual picture of the dimmed saver must stay readable
	paintDots(cv.getContext('2d'), vis, cv.width, cv.height, !!spec.tex);
	return cv;
}
function stillHex(spec) {
	var v = stillSim(spec).visible(), out = [];
	for (var y = 0; y < H; y++) {
		var row = '';
		for (var x = 0; x < W; x += 4) {
			var n = 0;
			for (var k = 0; k < 4; k++) n = (n << 1) | (v.on && v.fb[y * W + x + k] ? 1 : 0);
			row += n.toString(16);
		}
		out.push(row);
	}
	return out.join('\n');
}

/* ------------------------------------------------------------------- widget --- */

var TXT = {
	hu: {
		help: '▲▼ lapozás · ↵ menü / kiválasztás · ↵ hosszan: vissza', aria: 'AktIOme vezérlő előlapja (szimuláció)',
		up: 'Fel', down: 'Le', enter: 'Enter', amb: 'Hangulat-LED-ek', screen: 'OLED kijelző',
		photo: 'Az AktIOme Core vezérlő felülről, a kijelzővel, a gombokkal és az állapotjelző LED-ekkel',
		sd: 'SD-kártya kivétele', esp: 'Wi-Fi modul leáll', gnd: 'GND-biztosíték', temp: 'Hőmérő hiba', extio: 'EXTIO leválik', reset: 'Visszaállítás'
	},
	en: {
		help: '▲▼ browse · ↵ menu / select · hold ↵: back', aria: 'AktIOme Controller front panel (simulation)',
		up: 'Up', down: 'Down', enter: 'Enter', amb: 'Ambient LEDs', screen: 'OLED display',
		photo: 'The AktIOme Core controller from above, with its display, buttons and status LEDs',
		sd: 'Remove SD card', esp: 'Wi-Fi module stops', gnd: 'GND fuse blown', temp: 'Sensor fault', extio: 'EXTIO disconnects', reset: 'Reset'
	}
};
/* the photo skin's picture: box3d/r_web/panel_top.webp = blend/final_top/view7.png cut at (175,190)-(1205,820);
   all numbers in its pixels. crops = [minimum widget width, [x0,y0,x1,y1]] from wide to narrow; led = [cx,cy,rx,ry]; btn = [cx,cy,r] */
var PHOTO_TOP = {
	src: 'r_web/panel_top.webp', W: 1030, H: 630,
	crops: [[900, [0, 0, 1030, 630]], [560, [20, 170, 760, 400]], [0, [385, 222, 765, 398]]],
	oled: [403.5, 244.5, 611, 348.5],
	led: [[58.5, 207.5, 9, 4.5], [58.5, 228.5, 9, 4.5], [58.5, 249, 9, 4.5], [58.5, 270, 9, 4.5], [58.5, 291, 9, 4.5], [58.5, 312.5, 9, 4.5]],
	btn: [[734, 242.5, 24], [734, 306.5, 24], [734, 375, 24]]
};
var LED_NAMES = ['Running', 'MQTT Status', 'SD Status', 'CAN Status', 'EXTIO Status', 'Fault LED'];
var SCEN = ['sd', 'esp', 'gnd', 'temp', 'extio'];

var CSS = [
	'.aktoled{--ao-fg:#1d2733;--ao-mut:#5b6775;--ao-chip:#eef2f6;--ao-bd:#cfd8e2;--ao-acc:#0b6bcb;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ao-fg);max-width:720px;margin:0 auto;outline:none;-webkit-tap-highlight-color:transparent;box-sizing:border-box}',
	'html[data-theme=dark] .aktoled{--ao-fg:#dfe6ee;--ao-mut:#93a1b1;--ao-chip:#1b2430;--ao-bd:#334256;--ao-acc:#3f9dff}',
	'.aktoled *{box-sizing:border-box}',
	'.aktoled .ao-panel{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:16px;align-items:center;padding:16px 18px;border-radius:16px;background:linear-gradient(160deg,#2a2f35,#15181c);box-shadow:inset 0 1px 0 rgba(255,255,255,.07),0 8px 24px rgba(0,0,0,.22)}',
	'.aktoled:focus-visible .ao-panel{box-shadow:0 0 0 3px var(--ao-acc),0 8px 24px rgba(0,0,0,.22)}',
	'.aktoled .ao-leds{display:grid;gap:9px}',
	'.aktoled .ao-led{display:flex;align-items:center;gap:8px;font-size:10.5px;letter-spacing:.02em;color:#d3d9df;white-space:nowrap}',
	'.aktoled .ao-led i{flex:none;width:10px;height:10px;border-radius:50%;background:#3b2f17;box-shadow:inset 0 0 0 1px rgba(0,0,0,.6);transition:background .06s,box-shadow .06s}',
	'.aktoled .ao-led.g i{background:#16351f}',
	'.aktoled .ao-led.on i{background:#ffb21e;box-shadow:0 0 5px 2px rgba(255,170,30,.65)}',
	'.aktoled .ao-led.g.on i{background:#45e06f;box-shadow:0 0 5px 2px rgba(70,225,110,.6)}',
	'.aktoled .ao-led.hi.on i{background:#ffc246;box-shadow:0 0 8px 3px rgba(255,180,40,.85)}',
	'.aktoled .ao-mid{min-width:0}',
	'.aktoled .ao-scr{padding:7px;border-radius:7px;background:#050608;border:1px solid #2c3036;box-shadow:inset 0 0 12px rgba(0,0,0,.8)}',
	'.aktoled canvas{display:block;width:100%;height:auto;aspect-ratio:2/1;image-rendering:pixelated;filter:drop-shadow(0 0 1.5px rgba(63,157,255,.45))}',
	'.aktoled .ao-amb{display:flex;justify-content:center;gap:22px;margin-top:11px}',
	'.aktoled .ao-amb i{width:13px;height:13px;border-radius:3px;background:#222;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12)}',
	'.aktoled .ao-btns{display:flex;flex-direction:column;gap:12px}',
	'.aktoled .ao-btn{width:46px;height:46px;border-radius:50%;border:0;padding:0;cursor:pointer;color:#e8edf2;font-size:18px;line-height:46px;background:radial-gradient(circle at 35% 30%,#5d636b,#2b2f34 72%);box-shadow:0 3px 0 #0b0c0e,0 4px 8px rgba(0,0,0,.45);touch-action:none;user-select:none;-webkit-user-select:none}',
	'.aktoled .ao-btn.dn{transform:translateY(2px);box-shadow:0 1px 0 #0b0c0e,0 1px 3px rgba(0,0,0,.45)}',
	'.aktoled .ao-btn:focus-visible{outline:2px solid var(--ao-acc);outline-offset:2px}',
	'.aktoled .ao-help{margin:10px 0 6px;text-align:center;font-size:12.5px;color:var(--ao-mut)}',
	'.aktoled .ao-chips{display:flex;flex-wrap:wrap;justify-content:center;gap:6px}',
	'.aktoled .ao-chip{font:inherit;font-size:12.5px;padding:5px 11px;border-radius:999px;border:1px solid var(--ao-bd);background:var(--ao-chip);color:var(--ao-fg);cursor:pointer}',
	'.aktoled .ao-chip[aria-pressed=true]{background:var(--ao-acc);border-color:var(--ao-acc);color:#fff}',
	'.aktoled .ao-chip.rs{background:transparent}',
	'.aktoled.ao-narrow .ao-panel{grid-template-columns:minmax(0,1fr) auto;gap:10px 12px;padding:12px}',
	'.aktoled.ao-narrow .ao-leds{grid-row:2;grid-column:1/-1;grid-template-columns:repeat(3,1fr);gap:7px 8px}',
	'.aktoled.ao-narrow .ao-led{font-size:9.5px;gap:6px}',
	'.aktoled.ao-narrow .ao-btn{width:42px;height:42px;line-height:42px}',
	'.aktoled.ao-photo{max-width:1040px}',
	'.aktoled .ao-pv{position:relative;overflow:hidden;border-radius:12px;background:transparent;touch-action:manipulation}',
	'.aktoled .ao-pv img{position:absolute;max-width:none;height:auto;display:block;user-select:none;-webkit-user-select:none;pointer-events:none}',
	'.aktoled .ao-scrp{position:absolute;background:#050608;border-radius:1px}',
	'.aktoled .ao-scrp canvas{width:100%;height:100%;aspect-ratio:auto}',
	'.aktoled .ao-ledp{position:absolute;display:block}',
	'.aktoled .ao-ledp i{display:block;width:100%;height:100%;border-radius:2px}',
	'.aktoled .ao-btn.ao-btnp{position:absolute;border-radius:50%;background:transparent;box-shadow:none;line-height:normal}',
	'.aktoled .ao-btn.ao-btnp:hover{box-shadow:0 0 0 2px rgba(63,157,255,.55)}',
	'.aktoled .ao-btn.ao-btnp.dn{transform:none;background:rgba(0,0,0,.28);box-shadow:0 0 0 2px rgba(63,157,255,.8)}',
	'.aktoled .ao-ledrow{display:none}',
	'.aktoled.ao-pnarrow .ao-ledrow{display:grid;grid-template-columns:repeat(3,1fr);gap:7px 8px;margin-top:8px;padding:9px 11px;border-radius:10px;background:#1d2126}',
	'.aktoled.ao-pnarrow .ao-ledrow .ao-led{font-size:9.5px;gap:6px}',
	'.aktoled:focus-visible .ao-pv{box-shadow:0 0 0 3px var(--ao-acc)}',	'.aktoled.ao-narrow .ao-scr{padding:5px}'
].join('\n');

function injectCss() {
	if (document.getElementById('aktoled-css')) return;
	var s = document.createElement('style');
	s.id = 'aktoled-css';
	s.textContent = CSS;
	document.head.appendChild(s);
}

function mount(el, opts) {
	opts = opts || {};
	if (typeof el === 'string') el = document.querySelector(el);
	injectCss();
	var lang = opts.lang === 'en' ? 'en' : 'hu', T = TXT[lang];
	var sim = new Sim({ saverMs: opts.saverMs, offMs: opts.offMs, clearHoldMs: opts.clearHoldMs, boot: opts.boot !== false, data: opts.data, jumpOnError: opts.jumpOnError !== false });
	var rootEl = document.createElement('div');
	rootEl.className = opts.photo ? 'aktoled ao-photo' : 'aktoled';
	rootEl.tabIndex = 0;
	rootEl.setAttribute('role', 'group');
	rootEl.setAttribute('aria-label', T.aria);
	var ph = opts.photo, h;
	function ledCls(i) { return 'ao-led' + (i === 0 ? ' g' : '') + (i === 5 ? ' hi' : ''); }
	if (ph) {
		// photo skin: the simulator laid over a real top-view picture of the controller (opts.photo, see PHOTO_TOP)
		h = '<div class="ao-pv"><img src="' + ph.src + '" alt="' + T.photo + '" draggable="false">' +
			'<div class="ao-scrp"><canvas role="img" aria-label="' + T.screen + '"></canvas></div>';
		LED_NAMES.forEach(function (n, i) { h += '<div class="' + ledCls(i) + ' ao-ledp" title="' + n + '"><i></i></div>'; });
		[T.up, T.down, T.enter].forEach(function (n, i) { h += '<button type="button" class="ao-btn ao-btnp" data-b="' + i + '" aria-label="' + n + '"></button>'; });
		h += '</div><div class="ao-leds ao-ledrow">';
		LED_NAMES.forEach(function (n, i) { h += '<div class="' + ledCls(i) + '"><i></i><span>' + n + '</span></div>'; });
		h += '</div>';
	} else {
		h = '<div class="ao-panel"><div class="ao-leds">';
		LED_NAMES.forEach(function (n, i) { h += '<div class="' + ledCls(i) + '"><i></i><span>' + n + '</span></div>'; });
		h += '</div><div class="ao-mid"><div class="ao-scr"><canvas role="img" aria-label="' + T.screen + '"></canvas></div>' +
			'<div class="ao-amb" role="img" aria-label="' + T.amb + '"><i></i><i></i><i></i></div></div><div class="ao-btns">' +
			'<button type="button" class="ao-btn" data-b="0" aria-label="' + T.up + '">▲</button>' +
			'<button type="button" class="ao-btn" data-b="1" aria-label="' + T.down + '">▼</button>' +
			'<button type="button" class="ao-btn" data-b="2" aria-label="' + T.enter + '">↵</button></div></div>';
	}
	if (opts.help !== false) h += '<div class="ao-help">' + T.help + '</div>';
	if (opts.scenarioButtons) {
		h += '<div class="ao-chips">';
		SCEN.forEach(function (k) { h += '<button type="button" class="ao-chip" data-s="' + k + '" aria-pressed="false">' + T[k] + '</button>'; });
		h += '<button type="button" class="ao-chip rs" data-s="reset">' + T.reset + '</button></div>';
	}
	rootEl.innerHTML = h;
	el.appendChild(rootEl);

	var cv = rootEl.querySelector('canvas'), ctx = cv.getContext('2d');
	var ledEls = [].slice.call(rootEl.querySelectorAll('.ao-led')), ambEls = [].slice.call(rootEl.querySelectorAll('.ao-amb i'));
	var btnEls = [].slice.call(rootEl.querySelectorAll('.ao-btn')), chipEls = [].slice.call(rootEl.querySelectorAll('.ao-chip'));
	var lastVer = -1, lastKey = '', ledKey = '', raf = 0, last = performance.now(), acc = 0, dead = false;

	// a press lasts at least 80 ms, so a fast click / tap survives the 30 ms debounce
	// and quick repeated taps are queued (each needs a pause after it for the debounce too)
	var downAt = [0, 0, 0], held = [0, 0, 0], busy = [0, 0, 0], again = [0, 0, 0], relPend = [0, 0, 0];
	function doPress(id) {
		catchUp(performance.now());
		busy[id] = 1; downAt[id] = performance.now();
		sim.press(id); btnEls[id].classList.add('dn');
	}
	function doRelease(id) {
		catchUp(performance.now());
		relPend[id] = 0;
		sim.release(id); btnEls[id].classList.remove('dn');
		setTimeout(function () {
			busy[id] = 0;
			if (again[id] > 0 && !dead) { again[id]--; doPress(id); if (!held[id]) schedRelease(id); }
		}, 50);
	}
	function schedRelease(id) {
		if (relPend[id]) return;
		relPend[id] = 1;
		setTimeout(function () { doRelease(id); }, Math.max(0, 80 - (performance.now() - downAt[id])));
	}
	function setBtn(id, on) {
		if (on) {
			if (held[id]) return;
			held[id] = 1;
			if (busy[id]) { if (again[id] < 3) again[id]++; return; }
			doPress(id);
			return;
		}
		if (!held[id]) return;
		held[id] = 0;
		if (sim.raw[id]) schedRelease(id);
	}
	btnEls.forEach(function (b) {
		var id = +b.getAttribute('data-b');
		b.addEventListener('pointerdown', function (e) {
			e.preventDefault();
			try { b.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
			rootEl.focus({ preventScroll: true });
			setBtn(id, 1);
		});
		['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { b.addEventListener(n, function () { setBtn(id, 0); }); });
		b.addEventListener('contextmenu', function (e) { e.preventDefault(); });
		b.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') e.preventDefault(); });
	});
	var KEYS = { ArrowUp: 0, ArrowDown: 1, Enter: 2 };
	rootEl.addEventListener('keydown', function (e) {
		if (e.target.closest && e.target.closest('.ao-chip')) return;
		if (!(e.key in KEYS)) return;
		e.preventDefault();
		if (!e.repeat) setBtn(KEYS[e.key], 1);
	});
	rootEl.addEventListener('keyup', function (e) { if (e.key in KEYS) setBtn(KEYS[e.key], 0); });
	rootEl.addEventListener('blur', function () { [0, 1, 2].forEach(function (i) { setBtn(i, 0); }); }, true);

	chipEls.forEach(function (c) {
		c.addEventListener('click', function () {
			var k = c.getAttribute('data-s');
			if (k === 'reset') { inst.reset(); return; }
			if (sim.scen[k]) inst.clear(k); else inst.inject(k);
		});
	});
	function syncChips() { chipEls.forEach(function (c) { var k = c.getAttribute('data-s'); if (k !== 'reset') c.setAttribute('aria-pressed', sim.scen[k] ? 'true' : 'false'); }); }

	function place(e, x0, y0, x1, y1, c, k) {
		e.style.left = ((x0 - c[0]) * k).toFixed(1) + 'px'; e.style.top = ((y0 - c[1]) * k).toFixed(1) + 'px';
		e.style.width = ((x1 - x0) * k).toFixed(1) + 'px'; e.style.height = ((y1 - y0) * k).toFixed(1) + 'px';
	}
	function layoutPhoto(w) {
		var c = ph.crops[ph.crops.length - 1][1], narrow = 1;
		for (var j = 0; j < ph.crops.length; j++) if (w >= ph.crops[j][0]) { c = ph.crops[j][1]; narrow = j === ph.crops.length - 1; break; }
		var k = w / (c[2] - c[0]);
		rootEl.classList.toggle('ao-pnarrow', !!narrow && ph.crops.length > 1);
		var pv = rootEl.querySelector('.ao-pv'), img = pv.querySelector('img');
		pv.style.height = ((c[3] - c[1]) * k).toFixed(1) + 'px';
		img.style.width = (ph.W * k).toFixed(1) + 'px';
		img.style.left = (-c[0] * k).toFixed(1) + 'px'; img.style.top = (-c[1] * k).toFixed(1) + 'px';
		var o = ph.oled; place(pv.querySelector('.ao-scrp'), o[0], o[1], o[2], o[3], c, k);
		[].slice.call(pv.querySelectorAll('.ao-ledp')).forEach(function (e, i) { var l = ph.led[i]; place(e, l[0] - l[2], l[1] - l[3], l[0] + l[2], l[1] + l[3], c, k); });
		[].slice.call(pv.querySelectorAll('.ao-btnp')).forEach(function (e, i) { var b = ph.btn[i]; place(e, b[0] - b[2], b[1] - b[2], b[0] + b[2], b[1] + b[2], c, k); });
	}
	function resize() {
		var w = rootEl.clientWidth;
		rootEl.classList.toggle('ao-narrow', w < 500);
		if (ph && w > 0) layoutPhoto(w);
		var cw = Math.round(cv.clientWidth * (window.devicePixelRatio || 1));
		if (cw > 0 && cw !== cv.width) { cv.width = cw; cv.height = Math.round(cw / 2); lastKey = ''; }
	}
	var ro = window.ResizeObserver ? new ResizeObserver(resize) : null;
	if (ro) ro.observe(rootEl); else window.addEventListener('resize', resize);
	resize();

	function paint() {
		var vis = sim.visible(), key = sim.ver + '|' + vis.on + '|' + vis.dim + '|' + cv.width;
		if (key !== lastKey) { lastKey = key; paintDots(ctx, vis, cv.width, cv.height, false); }
		var L = sim.leds(), lk = L.led.join('') + L.level + L.ws.join(',') + L.wsBright;
		if (lk === ledKey) return;
		ledKey = lk;
		ledEls.forEach(function (e, j) { var i = j % 6; e.classList.toggle('on', !!L.led[i] && L.level > 0.05); e.style.opacity = L.led[i] ? (0.45 + 0.55 * L.level) : ''; });
		var c = L.ws, mx = Math.max(c[0], c[1], c[2]), k = L.wsBright;
		ambEls.forEach(function (e) {
			if (mx < 2) { e.style.background = ''; e.style.boxShadow = ''; return; }
			var f = k * (0.55 + 0.45 * mx / 255) * 255 / mx;		// keep the hue, lift dim colours so they read as lit
			var col = rgb([c[0] * f, c[1] * f, c[2] * f]);
			e.style.background = col;
			e.style.boxShadow = '0 0 ' + Math.round(10 * k) + 'px ' + Math.round(3 * k) + 'px ' + col;
		});
	}
	// advance the simulation to the wall clock in 10 ms steps (long gaps, e.g. a hidden tab, are jumped over)
	function catchUp(now) {
		var dt = now - last;
		if (dt <= 0) return;
		last = now;
		if (dt > 1500) { sim.skip(dt); dt = 0; }
		acc += dt;
		while (acc >= STEP_MS) { acc -= STEP_MS; sim.t += STEP_MS; sim.step(); }
	}
	function loop(now) {
		if (dead) return;
		catchUp(performance.now());
		paint();
		raf = requestAnimationFrame(loop);
	}
	raf = requestAnimationFrame(loop);
	var pump = setInterval(function () { catchUp(performance.now()); }, 50);	// keeps time going when rAF is throttled

	var inst = {
		sim: sim,
		el: rootEl,
		inject: function (n) { sim.inject(n); syncChips(); },
		clear: function (n) { sim.clearScen(n); syncChips(); },
		reset: function () { sim.resetAll(false); lastKey = ''; ledKey = ''; syncChips(); },
		destroy: function () { dead = true; cancelAnimationFrame(raf); clearInterval(pump); if (ro) ro.disconnect(); else window.removeEventListener('resize', resize); rootEl.remove(); }
	};
	return inst;
}

root.AktOled = { PHOTO_TOP: PHOTO_TOP, mount: mount, still: still, stillHex: stillHex, stillSim: stillSim, STILLS: STILLS, Sim: Sim, version: '1.0' };
})(typeof window !== 'undefined' ? window : this);
