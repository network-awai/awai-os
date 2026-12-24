/**
 * @fileoverview Closure externs for the shell/link CLJS builds.
 *
 * Every property name read across the CLJS/JS boundary must be declared
 * here. The release build uses advanced optimizations, which rename any
 * undeclared property; string-key checks (client-runtime descriptor
 * validation, link-request device binding) keep the original spelling, so
 * a missing entry boots in dev and fails in release. This includes names
 * that only plain-JS sources dot-read or destructure (e.g. deviceDid):
 * keep them even when no .cljs file mentions them.
 *
 * When adding interop, append the names and keep test/externs.test.js
 * green; it extracts the required set from src/shell/*.cljs,
 * src/link/main.cljs and the plain-JS boundary sources.
 * @externs
 */

Object.prototype.abort;
Object.prototype.aborted;
Object.prototype.account;
Object.prototype.accountabilities;
Object.prototype.accountDid;
Object.prototype.activity;
Object.prototype.addData;
Object.prototype.address;
Object.prototype.agents;
Object.prototype.amount;
Object.prototype.approval;
Object.prototype.approvals;
Object.prototype.assignee;
Object.prototype.at;
Object.prototype.AudioContext;
Object.prototype.authenticatorData;
Object.prototype.available;
Object.prototype.bluetooth;
Object.prototype.bots;
Object.prototype.bottom;
Object.prototype.brightness;
Object.prototype.catch;
Object.prototype.chainId;
Object.prototype.circleId;
Object.prototype.circleIds;
Object.prototype.circles;
Object.prototype.clientDataJSON;
Object.prototype.close;
Object.prototype.code;
Object.prototype.concat;
Object.prototype.connected;
Object.prototype.consent;
Object.prototype.cpu;
Object.prototype.cpu_percent;
Object.prototype.create;
Object.prototype.credentials;
Object.prototype.current;
Object.prototype.dapps;
Object.prototype.data;
Object.prototype.dataset;
Object.prototype.detail;
Object.prototype.device;
Object.prototype.devices;
Object.prototype.did;
Object.prototype.directMembers;
Object.prototype.directRoles;
Object.prototype.done;
Object.prototype.entries;
Object.prototype.error;
Object.prototype.ethereum;
Object.prototype.exec;
Object.prototype.expiresAt;
Object.prototype.filled;
Object.prototype.fillRate;
Object.prototype.filter;
Object.prototype.finally;
Object.prototype.find;
Object.prototype.focus;
Object.prototype.focusId;
Object.prototype.forEach;
Object.prototype.from;
Object.prototype.get;
Object.prototype.getBoundingClientRect;
Object.prototype.getElementById;
Object.prototype.getItem;
Object.prototype.getModuleCount;
Object.prototype.getPublicKey;
Object.prototype.getRandomValues;
Object.prototype.has;
Object.prototype.hash;
Object.prototype.id;
Object.prototype.image;
Object.prototype.includes;
Object.prototype.indexOf;
Object.prototype.install;
Object.prototype.isComposing;
Object.prototype.isDark;
Object.prototype.issuedAt;
Object.prototype.join;
Object.prototype.json;
Object.prototype.key;
Object.prototype.keyCode;
Object.prototype.kind;
Object.prototype.known;
Object.prototype.label;
Object.prototype.lang;
Object.prototype.length;
Object.prototype.link;
Object.prototype.loading;
Object.prototype.login;
Object.prototype.mac;
Object.prototype.make;
Object.prototype.map;
Object.prototype.maxDepth;
Object.prototype.mediaDevices;
Object.prototype.mem;
Object.prototype.mem_available_kb;
Object.prototype.memory;
Object.prototype.message;
Object.prototype.messages;
Object.prototype.method;
Object.prototype.metric;
Object.prototype.muted;
Object.prototype.name;
Object.prototype.nativeEvent;
Object.prototype.networks;
Object.prototype.next;
Object.prototype.nonce;
Object.prototype.now;
Object.prototype.offline;
Object.prototype.normalize;
Object.prototype.ok;
Object.prototype.onerror;
Object.prototype.onLine;
Object.prototype.onmessage;
Object.prototype.open;
Object.prototype.operation;
Object.prototype.paired;
Object.prototype.parentId;
Object.prototype.parse;
Object.prototype.passport;
Object.prototype.paused;
Object.prototype.people;
// The pinned consent runtime indexes its translation table by locale at runtime.
Object.prototype.ja;
Object.prototype.en;
Object.prototype.port;
Object.prototype.powered;
Object.prototype.preventDefault;
Object.prototype.privateKey;
Object.prototype.problem;
Object.prototype.prompt;
Object.prototype.proposals;
Object.prototype.proposalsOpen;
Object.prototype.publicKey;
Object.prototype.purpose;
Object.prototype.querySelector;
Object.prototype.querySelectorAll;
Object.prototype.rawId;
Object.prototype.reason;
Object.prototype.relayOrigin;
Object.prototype.remoteOperations;
Object.prototype.repeat;
Object.prototype.replace;
Object.prototype.request;
Object.prototype.response;
Object.prototype.reverse;
Object.prototype.role;
Object.prototype.roleIds;
Object.prototype.roles;
Object.prototype.rows;
Object.prototype.score;
Object.prototype.scrollIntoView;
Object.prototype.sdk_version;
Object.prototype.seconds;
Object.prototype.section;
Object.prototype.security;
Object.prototype.service;
Object.prototype.set;
Object.prototype.setItem;
Object.prototype.shiftKey;
Object.prototype.signal;
Object.prototype.signature;
Object.prototype.sink;
Object.prototype.skills;
Object.prototype.slice;
Object.prototype.some;
Object.prototype.speech;
Object.prototype.SpeechRecognition;
Object.prototype.ssid;
Object.prototype.start;
Object.prototype.startsWith;
Object.prototype.state;
Object.prototype.status;
Object.prototype.stop;
Object.prototype.stopPropagation;
Object.prototype.stringify;
Object.prototype.sub;
Object.prototype.subtreeMembers;
Object.prototype.subtreeRoles;
Object.prototype.summary;
Object.prototype.tasks;
Object.prototype.text;
Object.prototype.textContent;
Object.prototype.then;
Object.prototype.title;
Object.prototype.toISOString;
Object.prototype.toLocaleDateString;
Object.prototype.toLocaleTimeString;
Object.prototype.toLowerCase;
Object.prototype.topic;
Object.prototype.totals;
Object.prototype.top;
Object.prototype.trim;
Object.prototype.url;
Object.prototype.value;
Object.prototype.volume;
Object.prototype.webkitSpeechRecognition;
Object.prototype.wifi;
Object.prototype.worldId;
Object.prototype.schema;
Object.prototype.target;
Object.prototype.profile;
Object.prototype.entry;
Object.prototype.operations;
Object.prototype.adapter;
Object.prototype.version;
Object.prototype.capability;
Object.prototype.endpoint;
Object.prototype.origin;
Object.prototype.routes;
Object.prototype.path;
Object.prototype.DISPLAY_ORIGIN;
Object.prototype.GET_SCORE;
Object.prototype.LINK_ORIGIN;
Object.prototype.MEDIA_ORIGIN;
Object.prototype.NET_ORIGIN;
Object.prototype.P256_MULTICODEC;
Object.prototype.PASSPORT_ORIGIN;
Object.prototype.Point;
Object.prototype.RP_ID;
Object.prototype.Recognition;
Object.prototype.SESSION_MS;
Object.prototype.SIWE_STATEMENT;
Object.prototype.SOUND_ORIGIN;
Object.prototype.STATUS_ORIGIN;
Object.prototype.ZENOH_REST_ORIGIN;
Object.prototype.accept;
Object.prototype.add;
Object.prototype.additionalData;
Object.prototype.app;
Object.prototype.approvedOperations;
Object.prototype.atLink;
Object.prototype.audio;
Object.prototype.authBytes;
Object.prototype.blankState;
Object.prototype.body;
Object.prototype.bot;
Object.prototype.bytes;
Object.prototype.challenge;
Object.prototype.charCodeAt;
Object.prototype.checkedAt;
Object.prototype.checksumAddress;
Object.prototype.client;
Object.prototype.compressP256;
Object.prototype.compressedKey;
Object.prototype.connect;
Object.prototype.consentHost;
Object.prototype.continuous;
Object.prototype.createAnalyser;
Object.prototype.createClientConsentHost;
Object.prototype.createClientOperationBroker;
Object.prototype.createMediaStreamSource;
Object.prototype.createObjectStore;
Object.prototype.ct;
Object.prototype.decode;
Object.prototype.decrypt;
Object.prototype.depth;
Object.prototype.deriveBits;
Object.prototype.deriveKey;
Object.prototype.descendantsOf;
Object.prototype.deviceDid;
Object.prototype.directBots;
Object.prototype.ek;
Object.prototype.encode;
Object.prototype.encrypt;
Object.prototype.event;
Object.prototype.every;
Object.prototype.exp;
Object.prototype.exportKey;
Object.prototype.fftSize;
Object.prototype.format;
Object.prototype.fraction;
Object.prototype.freeze;
Object.prototype.fromBytes;
Object.prototype.fromCharCode;
Object.prototype.gen;
Object.prototype.generateKey;
Object.prototype.getAudioTracks;
Object.prototype.getByteTimeDomainData;
Object.prototype.getReader;
Object.prototype.getTracks;
Object.prototype.getUserMedia;
Object.prototype.hasOwn;
Object.prototype.hex;
Object.prototype.hostSupportedOperations;
Object.prototype.importKey;
Object.prototype.input;
Object.prototype.interimResults;
Object.prototype.invoke;
Object.prototype.io;
Object.prototype.isArray;
Object.prototype.isFinal;
Object.prototype.isFinite;
Object.prototype.isInteger;
Object.prototype.isSafeInteger;
Object.prototype.item;
Object.prototype.iv;
Object.prototype.job;
Object.prototype.js;
Object.prototype.jsonrpc;
Object.prototype.keccak_256;
Object.prototype.keys;
Object.prototype.langs;
Object.prototype.live;
Object.prototype.loadProofs;
Object.prototype.localeCompare;
Object.prototype.lowS;
Object.prototype.match;
Object.prototype.matter;
Object.prototype.max;
Object.prototype.mem_total_kb;
Object.prototype.membersOfRoles;
Object.prototype.min;
Object.prototype.minimum;
Object.prototype.mjs;
Object.prototype.namedCurve;
Object.prototype.network;
Object.prototype.new;
Object.prototype.nextId;
Object.prototype.nix;
Object.prototype.objectStore;
Object.prototype.on;
Object.prototype.onabort;
Object.prototype.oncomplete;
Object.prototype.onLevel;
Object.prototype.onState;
Object.prototype.onText;
Object.prototype.onend;
Object.prototype.onresult;
Object.prototype.onsuccess;
Object.prototype.onupgradeneeded;
Object.prototype.durability;
Object.prototype.optimism;
Object.prototype.out;
Object.prototype.p256;
Object.prototype.p256Did;
Object.prototype.padStart;
Object.prototype.params;
Object.prototype.parseInt;
Object.prototype.pipeThrough;
Object.prototype.pop;
Object.prototype.prefix;
Object.prototype.prehash;
Object.prototype.processLocally;
Object.prototype.proofs;
Object.prototype.prototype;
Object.prototype.psk;
Object.prototype.public;
Object.prototype.push;
Object.prototype.put;
Object.prototype.randomUUID;
Object.prototype.read;
Object.prototype.recoverPublicKey;
Object.prototype.reduce;
Object.prototype.removeItem;
Object.prototype.replaceAll;
Object.prototype.requestWalletBalance;
Object.prototype.requestedCapabilities;
Object.prototype.required;
Object.prototype.resolve;
Object.prototype.result;
Object.prototype.resultIndex;
Object.prototype.results;
Object.prototype.roleId;
Object.prototype.round;
Object.prototype.runtime;
Object.prototype.saved;
Object.prototype.secp256k1;
Object.prototype.sha256;
Object.prototype.revision;
Object.prototype.selector;
Object.prototype.protocol;
Object.prototype.broker;
Object.prototype.container;
Object.prototype.siweMessage;
Object.prototype.size;
Object.prototype.sort;
Object.prototype.soshiki;
Object.prototype.split;
Object.prototype.sqrt;
Object.prototype.subtle;
Object.prototype.subtreeMemberBots;
Object.prototype.test;
Object.prototype.toBytes;
Object.prototype.toFixed;
Object.prototype.toString;
Object.prototype.toUpperCase;
Object.prototype.transaction;
Object.prototype.transcript;
Object.prototype.type;
Object.prototype.unshift;
Object.prototype.useCallback;
Object.prototype.useEffect;
Object.prototype.useState;
Object.prototype.v1;
Object.prototype.valid;
Object.prototype.verified;
Object.prototype.verify;
Object.prototype.verifyLink;
Object.prototype.voice;
Object.prototype.whole;
Object.prototype.withId;
Object.prototype.zenoh;
Object.prototype.v;
Object.prototype.toLocaleString;
Object.prototype.ageSeconds;
Object.prototype.bb;
Object.prototype.issue;
Object.prototype.itonami;
Object.prototype.muse;
Object.prototype.node;
Object.prototype.nodes;
Object.prototype.observedAt;
Object.prototype.project;
Object.prototype.registered;
Object.prototype.tools;
Object.prototype.unknown;
Object.prototype.catalogSha256;
Object.prototype.checksum;
Object.prototype.commit;
Object.prototype.continuousMonitoring;
Object.prototype.fleet;
Object.prototype.issues;
Object.prototype.linear;
Object.prototype.organization;
Object.prototype.registryRevision;
Object.prototype.repository;
Object.prototype.runs;
Object.prototype.schedule;
Object.prototype.scope;
Object.prototype.unattributedProcessCount;
Object.prototype.added;
Object.prototype.authority;
Object.prototype.grants;
Object.prototype.substrate;
Object.prototype.floor;
Object.prototype.lastRun;
Object.prototype.model;
Object.prototype.persistence;
// Public fleet artifact / control-plane JSON boundary (advanced build).
Object.prototype.toLocaleString;
Object.prototype.adaptation;
Object.prototype.adapted;
Object.prototype.adaptedJobId;
Object.prototype.adaptedJobsConfigured;
Object.prototype.archived;
Object.prototype.artifact;
Object.prototype.artifactCid;
Object.prototype.attention;
Object.prototype.botGrant;
Object.prototype.botId;
Object.prototype.capabilities;
Object.prototype.cid;
Object.prototype.configured;
Object.prototype.confirmed;
Object.prototype.confirmedRuns;
Object.prototype.digest;
Object.prototype.disabled;
Object.prototype.enabled;
Object.prototype.flatMap;
Object.prototype.fresh;
Object.prototype.fromEntries;
Object.prototype.grantCid;
Object.prototype.held;
Object.prototype.holds;
Object.prototype.initiative;
Object.prototype.initiativeId;
Object.prototype.inputTokens;
Object.prototype.issueId;
Object.prototype.jobId;
Object.prototype.jobs;
Object.prototype.jobsConfigured;
Object.prototype.linearBound;
Object.prototype.linearResultConfirmed;
Object.prototype.mode;
Object.prototype.needsScript;
Object.prototype.nextSlot;
Object.prototype.original;
Object.prototype.originalJobsConfigured;
Object.prototype.outputTokens;
Object.prototype.owner;
Object.prototype.payload;
Object.prototype.private;
Object.prototype.profileChecksum;
Object.prototype.profileCommit;
Object.prototype.projectId;
Object.prototype.provider;
Object.prototype.readback;
Object.prototype.readiness;
Object.prototype.repo;
Object.prototype.repositories;
Object.prototype.repositoryCircles;
Object.prototype.requestedRepository;
Object.prototype.run;
Object.prototype.runId;
Object.prototype.scheduleHolds;
Object.prototype.serviceLoaded;
Object.prototype.sourceEnabled;
Object.prototype.sourceJobId;
Object.prototype.sourceJobs;
Object.prototype.timezone;
Object.prototype.tokenMetric;
Object.prototype.uuid;
Object.prototype.reportSource;
Object.prototype.queued;
Object.prototype.physics;
Object.prototype.rows;
Object.prototype.calendarCompiled;
Object.prototype.sourceProfile;
Object.prototype.physicsRollout;
Object.prototype.measurement;
Object.prototype.expected;
Object.prototype.nativeTests;
Object.prototype.actuation;
Object.prototype.count;
Object.prototype.otehon;
Object.prototype.material;
Object.prototype.vm;
Object.prototype.health;
Object.prototype.compute;
Object.prototype.computeNode;
Object.prototype.replicaNode;
Object.prototype.replicas;
Object.prototype.currentReplicas;
Object.prototype.vmJobsConfigured;
Object.prototype.vmReplicasHealthy;

Object.prototype.group;
Object.prototype.stabilization;

Object.prototype.drift;
Object.prototype.manifest;
Object.prototype.sourceObservedAt;
Object.prototype.manifestAudit;
Object.prototype.navigator;
Object.prototype.storage;
Object.prototype.persist;
Object.prototype.persisted;
Object.prototype.persistent;
Object.prototype.ceil;
Object.prototype.circleCount;
Object.prototype.counts;
Object.prototype.groups;
Object.prototype.page;
Object.prototype.radius;
Object.prototype.stale;
Object.prototype.x;
Object.prototype.y;

Object.prototype.level;

Object.prototype.pages;

Object.prototype.totalNodes;

Object.prototype.totalBots;

Object.prototype.children;

Object.prototype.descendants;

Object.prototype.eachAfter;

Object.prototype.hierarchy;

Object.prototype.matchCount;

Object.prototype.org;

Object.prototype.pack;

Object.prototype.padding;

Object.prototype.parent;

Object.prototype.query;

Object.prototype.source;

Object.prototype.sum;

Object.prototype.organizationCount;

Object.prototype.r;

Object.prototype.addEventListener;

Object.prototype.matchMedia;

Object.prototype.matches;

Object.prototype.removeEventListener;

Object.prototype.animated;

Object.prototype.cycleState;

Object.prototype.display;

Object.prototype.expr;

Object.prototype.minutes;

Object.prototype.periodMs;

Object.prototype.phase;

Object.prototype.sourceSchedule;

Object.prototype.blankOrganizations;

Object.prototype.botCycle;

Object.prototype.cycle;

Object.prototype.linearIssue;

Object.prototype.linearProject;

Object.prototype.memberships;

Object.prototype.orgState;

Object.prototype.organizationOptions;

Object.prototype.parents;

Object.prototype.targetOrg;

Object.prototype.validateOrganizations;

Object.prototype.entityId;

Object.prototype.organizations;

// Responsibility grouping and Goals read by CLJS via js->clj.
Object.prototype.assign;
Object.prototype.circleGoal;
Object.prototype.grouping;
Object.prototype.layoutWeight;
Object.prototype.leaves;
Object.prototype.responsibilityTree;
Object.prototype.values;
Object.prototype.actors;
Object.prototype.botIds;
Object.prototype.catalog;
Object.prototype.family;
Object.prototype.issueBound;
Object.prototype.observation;
Object.prototype.unit;
Object.prototype.goal;
Object.prototype.keyResults;
Object.prototype.parentGoalId;
Object.prototype.ownerRoleId;
Object.prototype.timeframe;
Object.prototype.metrics;
Object.prototype.issueKeys;
Object.prototype.responsibilityCount;
Object.prototype.charterCount;
Object.prototype.ancestorIds;
Object.prototype.ancestors;
Object.prototype.progress;
Object.prototype.activityHistory;
Object.prototype.botName;
Object.prototype.execution;
Object.prototype.executionCoverage;
Object.prototype.heartbeatAt;
Object.prototype.recovering;
Object.prototype.resultChangedAt;
Object.prototype.running;
Object.prototype.startedAt;
Object.prototype.updated;
Object.prototype.waiting;
Object.prototype.activitySummary;
Object.prototype.botActivity;
Object.prototype.completedAt;
Object.prototype.verifiedExecution;
Object.prototype.firstObservedAt;
Object.prototype.motion;
Object.prototype.executionObserved;
Object.prototype.lastObservedAt;
Object.prototype.events;
Object.prototype.baseline;
Object.prototype.PluralRules;
Object.prototype.localStorage;
Object.prototype.locale;
Object.prototype.select;
Object.prototype.shown;
Object.prototype.total;
Object.prototype.ui;
Object.prototype.timeZoneName;
Object.prototype.CHAT_MODEL;
Object.prototype.CHAT_ORIGIN;
Object.prototype.before;
Object.prototype.chatHistoryOperation;
Object.prototype.chatOperation;
Object.prototype.aliasOperations;
Object.prototype.identityOperations;
Object.prototype.MAIL_ORIGIN;
Object.prototype.aliasId;
Object.prototype.aliases;
Object.prototype.backend;
Object.prototype.basis;
Object.prototype.counterparty;
Object.prototype.engine;
Object.prototype.epoch;
Object.prototype.headCid;
Object.prototype.principalId;
Object.prototype.routing;
Object.prototype.createBroker;
Object.prototype.html;
Object.prototype.requestId;
Object.prototype.store;
Object.prototype.nextCursor;

Object.prototype.action;
Object.prototype.chatCreateOperation;
Object.prototype.chatSessionsOperation;
Object.prototype.session;
Object.prototype.sessionId;
Object.prototype.sessions;
Object.prototype.agentPresence;
Object.prototype.invocationId;
Object.prototype.recent;
Object.prototype.directoryRows;
Object.prototype.directoryState;
Object.prototype.decodeAgentPresence;
Object.prototype.agentSessions;
Object.prototype.readAgentSelection;
Object.prototype.chooseAgent;
Object.prototype.subscribeAgentSelection;
Object.prototype.agent;
Object.prototype.b;
Object.prototype.catalogSha;
Object.prototype.conversation;
Object.prototype.conversationBots;
Object.prototype.crypto;
Object.prototype.executions;
Object.prototype.instanceId;
Object.prototype.limit;
Object.prototype.presence;
Object.prototype.resident;
Object.prototype.residentBots;
Object.prototype.residentCoverage;
Object.prototype.scheduled;
Object.prototype.delete;
Object.prototype.selection;
Object.prototype.decodePeerProgress;
Object.prototype.completedTurns;
Object.prototype.maxTurns;
Object.prototype.cycleKey;
Object.prototype.cycles;
Object.prototype.speakerName;
Object.prototype.peer;
Object.prototype.participants;
// Shared Mission/peer read-model exports.
Object.prototype.missionGoals;
Object.prototype.circleCooperations;

Object.prototype.today;

// AWAI-2970 network device readback across the CLJS boundary.
Object.prototype.managed;
Object.prototype.route;

Object.prototype.connectivity;

Object.prototype.iphone;
Object.prototype.attached;
Object.prototype.trust;

// AWAI-3011: Android native JSON is outside Closure's property-renaming graph.
Object.prototype.modality;
Object.prototype.maxTokens;
Object.prototype.installed;
Object.prototype.modalities;
Object.prototype.remote;
Object.prototype.busy;
Object.prototype.loaded;
Object.prototype.imported;
Object.prototype.inferenceHandoff;

// Bounded native setup-state JSON.
Object.prototype.complete;

// Existing Android/WebCrypto boundaries must retain their names in advanced builds.
Object.prototype.generate;
Object.prototype.startGeneration;
Object.prototype.info;
Object.prototype.isTrusted;
Object.prototype.exitCode;
Object.prototype.__TAURI_INTERNALS__;
Object.prototype.language;
Object.prototype.userAgent;
Object.prototype.algorithm;
Object.prototype.extractable;
Object.prototype.sign;
Object.prototype.usages;

// Native Android image result and verified local save wire fields.
Object.prototype.saveImage;
Object.prototype.imageId;
Object.prototype.modelSet;
Object.prototype.dataUrl;
Object.prototype.readbackVerified;
Object.prototype.uri;

// Caller-side inference cancel (#519): the request id that may match, and the fixed not-running answer.
Object.prototype.cancel;
Object.prototype.cancelled;

Object.prototype.readImage;
Object.prototype.conversation;
Object.prototype.chatBotsOperation;
Object.prototype.chatMediaOperation;
Object.prototype.chatPersona;
Object.prototype.sourceSha256;

Object.prototype.dispatchEvent;

Object.prototype.scrollTop;

Object.prototype.scrollHeight;
Object.prototype.clientHeight;
Object.prototype.clipboard;
Object.prototype.ctrlKey;
Object.prototype.currentTarget;
Object.prototype.metaKey;
Object.prototype.writeText;
Object.prototype.ready;
Object.prototype.ensureAgentTransport;

// Bounded local-speech and live Bot transport boundary.
Object.prototype.VOICE_DURATION_MS;
Object.prototype.VOICE_MAX_TURNS;
Object.prototype.VOICE_ORIGIN;
Object.prototype.VOICE_PATH;
Object.prototype.VOICE_PROTOCOL;
Object.prototype.WebSocket;
Object.prototype.WebSocketImpl;
Object.prototype.active;
Object.prototype.bufferedAmount;
Object.prototype.capturedSamples;
Object.prototype.channel;
Object.prototype.controller;
Object.prototype.durationMs;
Object.prototype.elapsedMs;
Object.prototype.extra;
Object.prototype.href;
Object.prototype.local;
Object.prototype.microphoneGranted;
Object.prototype.microphoneTested;
Object.prototype.once;
Object.prototype.password;
Object.prototype.pathname;
Object.prototype.readyState;
Object.prototype.recognitionMs;
Object.prototype.recognitionSamples;
Object.prototype.reject;
Object.prototype.remoteAudio;
Object.prototype.runtimeDescriptor;
Object.prototype.sampleRate;
Object.prototype.samples;
Object.prototype.search;
Object.prototype.send;
Object.prototype.stopped;
Object.prototype.supported;
Object.prototype.synthesisMs;
Object.prototype.syntheticAudio;
Object.prototype.timer;
Object.prototype.token;
Object.prototype.username;
Object.prototype.visibilityState;
Object.prototype.voiceOperation;
Object.prototype.voiceScope;

Object.prototype.microphoneAvailable;

Object.prototype.capturePolicy;
Object.prototype.EGOV_ORIGIN;
Object.prototype.article;
Object.prototype.egovOperation;
Object.prototype.lawId;
Object.prototype.go;
Object.prototype.jp;
Object.prototype.law_full_text_format;

// Awai support panel (AWAI-3170): desk origin, card, approval and receipt fields.
Object.prototype.supportOperations;
Object.prototype.supportDeskOrigin;
Object.prototype.cardText;
Object.prototype.card;
Object.prototype.transferId;
Object.prototype.recipient;
Object.prototype.bot;
Object.prototype.sponsor;
Object.prototype.amount;
Object.prototype.chainId;
Object.prototype.expiresMs;
Object.prototype.purpose;
Object.prototype.received;
Object.prototype.height;
Object.prototype.finality;
Object.prototype.finalized;
Object.prototype.unknown;
Object.prototype.cause;
Object.prototype.APPROVAL_KIND;
Object.prototype.ambiguous;
Object.prototype.deskOrigin;
Object.prototype.sig;
Object.prototype.spki;
Object.prototype.support;
Object.prototype.wording;
Object.prototype.RECIPIENT;

// Awai compute panel (AWAI-3115): desk origin, offer, order and work receipt fields.
Object.prototype.computeOperations;
Object.prototype.computeDeskOrigin;
Object.prototype.computeProviderDid;
Object.prototype.offerText;
Object.prototype.offer;
Object.prototype.orderId;
Object.prototype.provider;
Object.prototype.OFFER_KIND;
Object.prototype.WORK_RECEIPT_KIND;
Object.prototype.compute;
Object.prototype.consumer;
Object.prototype.work;
Object.prototype.cljc;
Object.prototype.fundingPayload;
Object.prototype["funding-signature"];
Object.prototype["funding-payload"];
Object.prototype.engineCalls;
Object.prototype.measured;
Object.prototype.output;
// Finding-9 disclosure keys (AWAI-3115 compute, AWAI-3883): read by name by the
// canonical client runtime's string-key checks in advanced builds.
Object.prototype.country;
Object.prototype.frequency;
Object.prototype.withdrawal;
Object.prototype["special-care"];
Object.prototype.disclosure;
Object.prototype.note;
Object.prototype.countryStatus;
Object.prototype.confirmCondition;
Object.prototype.CHAT_DISCLOSURE;
Object.prototype.RELAY_DISCLOSURE;
Object.prototype.OPTIMISM_DISCLOSURE;

// awai.link.v1 purposes (AWAI-2898 Drive, AWAI-3478 Itonami Bot launch): the
// WebAuthn clientData flag and the launch fields are read by name from parsed JSON.
Object.prototype.crossOrigin;
Object.prototype.drive;
Object.prototype.launch;
Object.prototype.business_id;
Object.prototype.business_name;
Object.prototype.assignment_id;
Object.prototype.wallet_address;
Object.prototype.credit_limit_micros;

// AWAI-3401: device.js imports the WNFS account proof issuer; the boundary guard
// counts imported names as properties, so declare it to keep release names stable.
Object.prototype.issueWnfsAccountProof;

Object.prototype.screenToolsAvailable;

Object.prototype.screenTool;

// The native Awai Home IPC result and host account proof.
Object.prototype.issueHostAccountProof;
Object.prototype.uid;
Object.prototype.proof;
Object.prototype.claim;
Object.prototype.expires;
Object.prototype.issued;
Object.prototype.host;
Object.prototype.fromBase64Url;
Object.prototype.toBase64Url;

// AWAI-3884: finding-9 disclosure keys and the disclosure constants beside them
// (runtime.js, voice-channel-contract.js, awai-support.js, egov-host.js): the
// canonical runtime reads disclosure fields by name, so Closure must not rename them.
Object.prototype.country;
Object.prototype.frequency;
Object.prototype.withdrawal;
Object.prototype.SUPPORT_DISCLOSURE;
Object.prototype.RELAY_DISCLOSURE;
Object.prototype.OPTIMISM_DISCLOSURE;
Object.prototype.chatDisclosure;

// IndexedDB transaction handlers used by src/identity/device.js (#549).
Object.prototype.onabort;
Object.prototype.oncomplete;

// AWAI-4309 §2: runtime descriptor workers field and canonical noun.verb operation exports/names.
Object.prototype.workers;
Object.prototype.CANONICAL_OPERATION_RE;
Object.prototype.LEGACY_OPERATION_ALIASES;
Object.prototype.LEGACY_OPERATION_SUNSET;
Object.prototype.normalizeOperationSelector;
Object.prototype.awai;
Object.prototype.await;
Object.prototype.converse;
Object.prototype.deliver;
Object.prototype.envelope;
Object.prototype.list;
Object.prototype.prepare;
Object.prototype.receipt;
Object.prototype.record;
Object.prototype.recover;
Object.prototype.verb;

// AWAI-4309 §4 (G6) / AWAI-4153 & §1: local-conversation IndexedDB persistence & direct Broker bind.
Object.prototype.actualRev;
Object.prototype.clearConversation;
Object.prototype.committedRecord;
Object.prototype.contains;
Object.prototype.conversationId;
Object.prototype.deleted;
Object.prototype.draft;
Object.prototype.expectedRev;
Object.prototype.field;
Object.prototype.found;
Object.prototype.indexedDB;
Object.prototype.inference;
Object.prototype.invalidateStatus;
Object.prototype.keyPath;
Object.prototype.latest;
Object.prototype.load;
Object.prototype.nextSessionId;
Object.prototype.normalized;
Object.prototype.objectStoreNames;
Object.prototype.rev;
Object.prototype.subject;
Object.prototype.updatedAt;
Object.prototype.content;
Object.prototype.orca;
