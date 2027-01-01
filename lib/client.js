window.__ModuleLoader__.load({
	id: "dsh-team-orchestrator",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		const BASE = `/plugins/dsh-team-orchestrator`;
		async function apiGet(path) {
			try {
				const response = await fetch(`${BASE}${path}`, {
					credentials: "same-origin",
					cache: "no-store"
				});
				let data = null;
				try {
					data = await response.json();
				} catch {
					data = null;
				}
				if (data === null) return {
					ok: false,
					error: `HTTP ${response.status}`
				};
				return data;
			} catch (error) {
				return {
					ok: false,
					error: error instanceof Error ? error.message : String(error)
				};
			}
		}
		async function apiPost(path, body) {
			try {
				const response = await fetch(`${BASE}${path}`, {
					method: "POST",
					credentials: "same-origin",
					cache: "no-store",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body)
				});
				let data = null;
				try {
					data = await response.json();
				} catch {
					data = null;
				}
				if (data === null) return {
					ok: false,
					error: `HTTP ${response.status}`
				};
				return data;
			} catch (error) {
				return {
					ok: false,
					error: error instanceof Error ? error.message : String(error)
				};
			}
		}
		function getState(sessionId) {
			return apiGet(`/state?sessionId=${encodeURIComponent(sessionId)}`);
		}
		function getModels(refresh = false) {
			return apiGet(`/models${refresh ? "?refresh=1" : ""}`);
		}
		function getInbox(sessionId) {
			return apiGet(`/inbox?sessionId=${encodeURIComponent(sessionId)}`);
		}
		/**
		* List the preset library for the `/team-use` command picker. A distinct
		* lightweight endpoint keeps prompt bodies out of the dropdown fetch.
		*/
		async function getPresetChoices(sessionId, signal) {
			const response = await fetch(`${BASE}/presets?sessionId=${encodeURIComponent(sessionId)}`, {
				credentials: "same-origin",
				cache: "no-store",
				signal
			});
			let data = null;
			try {
				data = await response.json();
			} catch {
				data = null;
			}
			if (!response.ok || !data || data.ok !== true) {
				const detail = typeof data?.error === "string" && data.error.length > 0 ? data.error : `HTTP ${response.status}`;
				throw new Error(`无法读取团队预设库：${detail}`);
			}
			return {
				presets: Array.isArray(data.presets) ? data.presets : [],
				activePresetId: typeof data.activePresetId === "string" ? data.activePresetId : null
			};
		}
		function ackIntent(sessionId, requestId) {
			return apiPost("/ui/ack", {
				sessionId,
				requestId
			});
		}
		function saveDraft(payload) {
			return apiPost("/save", payload);
		}
		function generatePrompt(draft, sessionId) {
			return apiPost("/prompt/generate", {
				draft,
				sessionId
			});
		}
		function duplicatePreset(id) {
			return apiPost("/duplicate", { id });
		}
		function deletePreset(id) {
			return apiPost("/delete", { id });
		}
		function applyPreset(sessionId, presetId) {
			return apiPost("/apply", {
				sessionId,
				presetId
			});
		}
		function overrideModel(sessionId, nodeKey, action, model) {
			return apiPost("/override", {
				sessionId,
				nodeKey,
				action,
				model
			});
		}
		function saveSessionTeam(payload) {
			return apiPost("/session-team/save", payload);
		}
		function previewSessionTeamSync(sessionId, regenerate = false) {
			return apiPost("/session-team/sync-preview", {
				sessionId,
				regenerate
			});
		}
		function confirmSessionTeamSync(payload) {
			return apiPost("/session-team/sync-confirm", payload);
		}
		function freezeSessionTeam(payload) {
			return apiPost("/session-team/freeze", payload);
		}
		function saveSessionTeamAs(payload) {
			return apiPost("/session-team/save-as", payload);
		}
		function setTeamSettings(payload) {
			return apiPost("/settings", payload);
		}
		//#endregion
		//#region src/client/store.ts
		let snapshot = {
			version: 0,
			intents: {},
			live: {}
		};
		const listeners = /* @__PURE__ */ new Set();
		function publish(next) {
			snapshot = next;
			for (const listener of [...listeners]) try {
				listener();
			} catch {}
		}
		function subscribeStore(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		}
		function getStoreSnapshot() {
			return snapshot;
		}
		function useStore() {
			return (0, react.useSyncExternalStore)(subscribeStore, getStoreSnapshot, getStoreSnapshot);
		}
		function setIntent(sessionId, intent) {
			publish({
				...snapshot,
				version: snapshot.version + 1,
				intents: {
					...snapshot.intents,
					[sessionId]: intent
				}
			});
		}
		function clearIntent(sessionId, intentId) {
			if (snapshot.intents[sessionId]?.id !== intentId) return;
			const intents = { ...snapshot.intents };
			delete intents[sessionId];
			publish({
				...snapshot,
				version: snapshot.version + 1,
				intents
			});
		}
		function setLive(sessionId, live) {
			publish({
				...snapshot,
				version: snapshot.version + 1,
				live: {
					...snapshot.live,
					[sessionId]: live
				}
			});
		}
		//#endregion
		//#region src/client/memberState.ts
		/**
		* Derive the display state of a member row. `created` falls back to the live
		* flag when talking to an older host that predates the catalog field, so the
		* panel keeps its previous behavior instead of inventing a "created" state.
		*/
		function memberState(node) {
			if (!node) return null;
			const live = Boolean(node.live ?? node.spawned);
			return {
				created: node.created ?? Boolean(node.spawned),
				live,
				running: Boolean(node.running)
			};
		}
		//#endregion
		//#region src/client/MindMap.tsx
		const PAD = 20;
		const ROOT_W = 132;
		const ROOT_H = 96;
		const GAP_X1 = 32;
		const GAP_X2 = 32;
		const GROUP_W = 118;
		const GROUP_H = 66;
		const MEMBER_W = 182;
		const MEMBER_H = 102;
		const MEMBER_GAP_Y = 12;
		const GROUP_GAP_Y = 18;
		const GROUP_X = 184;
		const MEMBER_X = 334;
		const CANVAS_W = 536;
		function readDrag(event) {
			try {
				const raw = event.dataTransfer.getData("application/x-dsh-team-orchestrator");
				if (!raw) return null;
				const parsed = JSON.parse(raw);
				if ((parsed?.kind === "member" || parsed?.kind === "group") && typeof parsed.id === "string") return parsed;
			} catch {}
			return null;
		}
		function statusBadge$1(status) {
			if (status === "fallback") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dto-badge dto-badge-warn",
				children: "降级"
			});
			if (status === "pinned") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dto-badge dto-badge-primary",
				children: "固定"
			});
			return null;
		}
		function MindMap(props) {
			const { draft, selected, runtime, modelLabel, onSelect, onAddGroup, onAddMember, onMemberDrop, onGroupDrop, onMemberToGroup } = props;
			const viewportRef = (0, react.useRef)(null);
			const [view, setView] = (0, react.useState)({
				scale: 1,
				x: 0,
				y: 0
			});
			const [dragging, setDragging] = (0, react.useState)(false);
			const panRef = (0, react.useRef)(null);
			const fittedRef = (0, react.useRef)(false);
			const layout = (0, react.useMemo)(() => {
				const groups = draft.groups.map((group) => {
					return {
						group,
						members: draft.members.filter((member) => member.groupId === group.id)
					};
				});
				let cursor = PAD;
				const groupLayouts = groups.map(({ group, members }) => {
					const blockHeight = Math.max(GROUP_H, members.length * 114 - MEMBER_GAP_Y);
					const groupY = cursor + (blockHeight - GROUP_H) / 2;
					const memberLayouts = members.map((member, index) => ({
						member,
						y: cursor + index * 114
					}));
					const entry = {
						group,
						members,
						x: GROUP_X,
						y: groupY,
						blockY: cursor,
						blockHeight,
						memberLayouts
					};
					cursor += blockHeight + GROUP_GAP_Y;
					return entry;
				});
				const blocksBottom = groupLayouts.length > 0 ? cursor - GROUP_GAP_Y : PAD;
				const blockSpan = blocksBottom - PAD;
				const totalH = Math.max(blocksBottom, 116) + PAD;
				const rootY = PAD + Math.max(0, (blockSpan - ROOT_H) / 2);
				return {
					groups: groupLayouts,
					root: {
						x: PAD,
						y: rootY
					},
					width: CANVAS_W,
					height: totalH
				};
			}, [draft.groups, draft.members]);
			function fitView() {
				const viewport = viewportRef.current;
				if (!viewport) return;
				const vw = viewport.clientWidth;
				const vh = viewport.clientHeight;
				const scale = Math.max(.5, Math.min(1, (vw - 8) / layout.width, (vh - 8) / layout.height));
				const x = Math.max(4, (vw - layout.width * scale) / 2);
				const y = Math.max(4, (vh - layout.height * scale) / 2);
				setView({
					scale,
					x,
					y
				});
			}
			(0, react.useEffect)(() => {
				if (!fittedRef.current) {
					fittedRef.current = true;
					const timer = window.setTimeout(fitView, 0);
					return () => window.clearTimeout(timer);
				}
			}, [layout.width, layout.height]);
			(0, react.useEffect)(() => {
				const viewport = viewportRef.current;
				if (!viewport) return;
				const observer = new ResizeObserver(() => {});
				observer.observe(viewport);
				return () => observer.disconnect();
			}, []);
			function onPointerDown(event) {
				if (event.target.closest(".dto-map-node")) return;
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				panRef.current = {
					pointerId: event.pointerId,
					clientX: event.clientX,
					clientY: event.clientY,
					x: view.x,
					y: view.y
				};
				setDragging(true);
			}
			function onPointerMove(event) {
				const pan = panRef.current;
				if (!pan || pan.pointerId !== event.pointerId) return;
				setView((current) => ({
					...current,
					x: pan.x + (event.clientX - pan.clientX),
					y: pan.y + (event.clientY - pan.clientY)
				}));
			}
			function endPan(event) {
				if (panRef.current?.pointerId === event.pointerId) {
					try {
						event.currentTarget.releasePointerCapture(event.pointerId);
					} catch {}
					panRef.current = null;
					setDragging(false);
				}
			}
			function onWheel(event) {
				if (!event.ctrlKey && !event.metaKey) return;
				event.preventDefault();
				const factor = event.deltaY < 0 ? 1.1 : .9;
				setView((current) => {
					const nextScale = Math.min(1.6, Math.max(.5, current.scale * factor));
					const rect = viewportRef.current?.getBoundingClientRect();
					if (!rect) return {
						...current,
						scale: nextScale
					};
					const px = event.clientX - rect.left;
					const py = event.clientY - rect.top;
					const ratio = nextScale / current.scale;
					return {
						scale: nextScale,
						x: px - (px - current.x) * ratio,
						y: py - (py - current.y) * ratio
					};
				});
			}
			function zoom(factor) {
				setView((current) => ({
					...current,
					scale: Math.min(1.6, Math.max(.5, current.scale * factor))
				}));
			}
			function dragStart(event, payload) {
				event.dataTransfer.setData("application/x-dsh-team-orchestrator", JSON.stringify(payload));
				event.dataTransfer.setData("text/plain", `${payload.kind}:${payload.id}`);
				event.dataTransfer.effectAllowed = "move";
			}
			function memberDrop(event, targetId) {
				event.preventDefault();
				event.stopPropagation();
				const payload = readDrag(event);
				if (payload?.kind === "member" && payload.id !== targetId) onMemberDrop(payload.id, targetId);
			}
			function groupDrop(event, targetId) {
				event.preventDefault();
				event.stopPropagation();
				const payload = readDrag(event);
				if (payload?.kind === "group" && payload.id !== targetId) onGroupDrop(payload.id, targetId);
				if (payload?.kind === "member") onMemberToGroup(payload.id, targetId);
			}
			function memberDragOver(event) {
				if (Array.from(event.dataTransfer.types).includes("application/x-dsh-team-orchestrator")) event.preventDefault();
			}
			const rootRuntime = runtime?.root;
			const selectedNode = selected;
			const rootMeta = rootRuntime?.currentModel ? modelLabel(rootRuntime.currentModel) : "来自输入框";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dto-map-shell",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dto-map-toolbar",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dto-btn dto-btn-sm",
							onClick: onAddGroup,
							children: "＋ 分组"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dto-btn dto-btn-sm",
							onClick: () => onAddMember(),
							children: "＋ 成员"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dto-hint",
							children: "点击节点编辑 · 拖动成员/分组调整顺序或换组"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-zoom-controls",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dto-icon-btn",
									title: "缩小",
									onClick: () => zoom(.88),
									children: "−"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: "dto-hint",
									style: {
										minWidth: 36,
										textAlign: "center"
									},
									children: [Math.round(view.scale * 100), "%"]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dto-icon-btn",
									title: "放大",
									onClick: () => zoom(1.14),
									children: "＋"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dto-btn dto-btn-sm",
									onClick: fitView,
									children: "适应"
								})
							]
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					ref: viewportRef,
					className: `dto-map-viewport${dragging ? " dragging" : ""}`,
					onPointerDown,
					onPointerMove,
					onPointerUp: endPan,
					onPointerCancel: endPan,
					onWheel,
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-map-stage",
						style: {
							width: layout.width,
							height: layout.height,
							transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
						},
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
								className: "dto-map-svg",
								width: layout.width,
								height: layout.height,
								"aria-hidden": "true",
								children: layout.groups.map((groupLayout) => {
									const rx = layout.root.x + ROOT_W;
									const ry = layout.root.y + ROOT_H / 2;
									const gx = groupLayout.x;
									const gy = groupLayout.y + GROUP_H / 2;
									const gxEnd = groupLayout.x + GROUP_W;
									return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("g", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
										className: "dto-map-link",
										d: `M ${rx} ${ry} C ${rx + GAP_X1 * .55} ${ry}, ${gx - GAP_X1 * .55} ${gy}, ${gx} ${gy}`
									}), groupLayout.memberLayouts.map(({ member, y }) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
										className: "dto-map-link",
										d: `M ${gxEnd} ${gy} C ${gxEnd + GAP_X2 * .55} ${gy}, ${MEMBER_X - GAP_X2 * .55} ${y + MEMBER_H / 2}, ${MEMBER_X} ${y + MEMBER_H / 2}`
									}, member.id))] }, groupLayout.group.id);
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: `dto-map-node dto-node-root${selectedNode?.kind === "root" ? " dto-selected" : ""}`,
								style: {
									left: layout.root.x,
									top: layout.root.y,
									width: ROOT_W,
									height: ROOT_H
								},
								onClick: () => onSelect({ kind: "root" }),
								role: "button",
								tabIndex: 0,
								onKeyDown: (event) => {
									if (event.key === "Enter" || event.key === " ") onSelect({ kind: "root" });
								},
								title: "主控：当前会话模型与根节点兜底策略",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-node-head",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dto-node-title",
											children: "主控（Lead）"
										}), rootRuntime?.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dto-node-running",
											title: "运行中"
										}) : null]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-node-role",
										children: "当前会话主代理；所有成员由主控直接分派。"
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-node-meta",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "dto-node-model",
											title: rootMeta,
											children: ["模型：", rootMeta]
										}), statusBadge$1(rootRuntime?.status)]
									})
								]
							}),
							layout.groups.map((groupLayout) => {
								const isSelected = selectedNode?.kind === "group" && selectedNode.id === groupLayout.group.id;
								return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: `dto-map-node dto-node-group${isSelected ? " dto-selected" : ""}`,
									style: {
										left: groupLayout.x,
										top: groupLayout.y,
										width: GROUP_W,
										height: GROUP_H
									},
									onClick: () => onSelect({
										kind: "group",
										id: groupLayout.group.id
									}),
									onDragOver: memberDragOver,
									onDrop: (event) => groupDrop(event, groupLayout.group.id),
									draggable: true,
									onDragStart: (event) => dragStart(event, {
										kind: "group",
										id: groupLayout.group.id
									}),
									role: "button",
									tabIndex: 0,
									onKeyDown: (event) => {
										if (event.key === "Enter" || event.key === " ") onSelect({
											kind: "group",
											id: groupLayout.group.id
										});
									},
									title: "分组只用于可视化归类；点击编辑，拖动排序",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-node-head",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dto-node-title",
											children: groupLayout.group.title
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "dto-node-count",
											children: [groupLayout.members.length, " 人"]
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn dto-btn-ghost dto-btn-sm dto-node-plus",
										onClick: (event) => {
											event.stopPropagation();
											onAddMember(groupLayout.group.id);
										},
										onPointerDown: (event) => event.stopPropagation(),
										title: "在这个分组里添加成员",
										children: "＋成员"
									})]
								}, groupLayout.group.id);
							}),
							layout.groups.flatMap((groupLayout) => groupLayout.memberLayouts.map(({ member, y }) => {
								const isSelected = selectedNode?.kind === "member" && selectedNode.id === member.id;
								const nodeRuntime = runtime?.members?.[member.id];
								const model = nodeRuntime?.currentModel ?? member.models[0] ?? null;
								const meta = nodeRuntime ? modelLabel(nodeRuntime.currentModel) : model ? modelLabel(model) : "继承主控策略";
								const isInherited = !member.models || member.models.length === 0;
								return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: `dto-map-node dto-node-member${isSelected ? " dto-selected" : ""}`,
									style: {
										left: MEMBER_X,
										top: y,
										width: MEMBER_W,
										height: MEMBER_H
									},
									onClick: () => onSelect({
										kind: "member",
										id: member.id
									}),
									onDragOver: memberDragOver,
									onDrop: (event) => memberDrop(event, member.id),
									draggable: true,
									onDragStart: (event) => dragStart(event, {
										kind: "member",
										id: member.id
									}),
									role: "button",
									tabIndex: 0,
									onKeyDown: (event) => {
										if (event.key === "Enter" || event.key === " ") onSelect({
											kind: "member",
											id: member.id
										});
									},
									title: "点击编辑成员；拖动排序或换组",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-node-head",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dto-node-title",
													children: member.name || "未命名成员"
												}),
												nodeRuntime?.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dto-node-running",
													title: "运行中"
												}) : null,
												statusBadge$1(nodeRuntime?.status)
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-node-role",
											children: member.role || "（职责待补充）"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-node-meta",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												className: "dto-node-model",
												title: meta,
												children: ["模型：", meta]
											}), isInherited && !nodeRuntime ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dto-badge",
												children: "继承"
											}) : null]
										})
									]
								}, member.id);
							}))
						]
					})
				})]
			});
		}
		//#endregion
		//#region src/client/Inspector.tsx
		function modelKey(ref) {
			return `${ref.provider}/${ref.model}`;
		}
		function statusBadge(status) {
			if (status === "fallback") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dto-badge dto-badge-warn",
				children: "自动降级"
			});
			if (status === "pinned") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dto-badge dto-badge-primary",
				children: "已固定"
			});
			if (status === "primary") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dto-badge dto-badge-success",
				children: "首选"
			});
			return null;
		}
		function ChainEditor(props) {
			const { chain, emptyText, addTitle, modelLabel, onChange, openModelPicker } = props;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dto-chain",
				children: [
					chain.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-chain-empty",
						children: emptyText
					}) : null,
					chain.map((ref, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-chain-item",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-chain-index",
								children: index + 1
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: "dto-chain-label dto-chain-pick",
								title: "点击重新选择这个模型",
								"aria-label": `${index === 0 ? "首选模型" : `第 ${index + 1} 优先级`}：${modelLabel(ref)}，点击重新选择模型`,
								onClick: () => openModelPicker({
									title: index === 0 ? "更换首选模型" : `更换第 ${index + 1} 优先级模型`,
									exclude: new Set(chain.filter((_, candidate) => candidate !== index).map(modelKey)),
									onPick: (next) => onChange(chain.map((candidate, candidateIndex) => candidateIndex === index ? next : candidate))
								}),
								children: [modelLabel(ref), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("small", { children: [
									index === 0 ? "首选模型" : `第 ${index + 1} 优先级`,
									ref.reasoningEffort ? ` · 思考强度 ${ref.reasoningEffort}` : " · 模型默认思考强度",
									" · 点击更换"
								] })]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "dto-chain-actions",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										title: "上移",
										disabled: index === 0,
										onClick: () => {
											const next = [...chain];
											[next[index - 1], next[index]] = [next[index], next[index - 1]];
											onChange(next);
										},
										children: "↑"
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										title: "下移",
										disabled: index === chain.length - 1,
										onClick: () => {
											const next = [...chain];
											[next[index], next[index + 1]] = [next[index + 1], next[index]];
											onChange(next);
										},
										children: "↓"
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										title: "移除",
										onClick: () => onChange(chain.filter((_, candidate) => candidate !== index)),
										children: "✕"
									})
								]
							})
						]
					}, `${modelKey(ref)}-${ref.reasoningEffort ?? ""}`)),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-chain-add",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dto-btn dto-btn-sm",
							onClick: () => openModelPicker({
								title: addTitle,
								exclude: new Set(chain.map(modelKey)),
								onPick: (ref) => onChange([...chain, ref])
							}),
							children: "＋ 添加模型"
						})
					})
				]
			});
		}
		function LiveBox(props) {
			const { nodeKey, node, modelLabel, openModelPicker, onOverride } = props;
			if (!node) return null;
			const state = memberState(node);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dto-live-box",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-live-box-title",
						children: [
							"当前会话实时状态 ",
							statusBadge(node.status),
							node.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-badge dto-badge-success",
								children: "运行中"
							}) : null,
							nodeKey !== "root" && state && !state.created ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-badge",
								children: "尚未创建"
							}) : null,
							nodeKey !== "root" && state && state.created && !state.live ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-badge",
								children: "已创建·空闲"
							}) : null,
							nodeKey !== "root" && state && state.created && state.live && !state.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-badge",
								children: "已创建·待命"
							}) : null
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-live-box-row",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dto-hint",
							children: "当前模型："
						}), modelLabel(node.currentModel)]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-live-box-row",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dto-hint",
							children: "首选模型："
						}), modelLabel(node.primaryModel)]
					}),
					node.pinnedModel ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-live-box-row",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dto-hint",
							children: "固定模型："
						}), modelLabel(node.pinnedModel)]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-live-box-actions",
						children: [node.canRestore ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dto-btn dto-btn-sm",
							onClick: () => onOverride(nodeKey, "restore"),
							children: "恢复首选"
						}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dto-btn dto-btn-sm",
							onClick: () => openModelPicker({
								title: nodeKey === "root" ? "固定主控模型" : "固定这个成员的模型",
								onPick: (ref) => onOverride(nodeKey, "pin", ref)
							}),
							children: node.pinnedModel ? "更换固定模型…" : "固定模型…"
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-hint",
						style: { marginTop: 6 },
						children: "临时干预只影响当前会话，不改预设；固定会暂停该节点的自动兜底，直到手动解除或切换团队。"
					})
				]
			});
		}
		function Inspector(props) {
			const { draft, selected, runtime, rootModel, modelLabel, mutateDraft, openModelPicker, onOverride, onClose } = props;
			const group = selected.kind === "group" ? draft.groups.find((candidate) => candidate.id === selected.id) : void 0;
			const member = selected.kind === "member" ? draft.members.find((candidate) => candidate.id === selected.id) : void 0;
			const memberNode = member ? runtime?.members?.[member.id] : void 0;
			const rootNode = runtime?.root;
			function patchMember(mutate) {
				if (!member) return;
				mutateDraft((current) => {
					const target = current.members.find((candidate) => candidate.id === member.id);
					if (target) mutate(target);
				});
			}
			function moveMember(dir) {
				if (!member) return;
				mutateDraft((current) => {
					const groupMembers = current.members.filter((candidate) => candidate.groupId === member.groupId);
					const other = groupMembers[groupMembers.findIndex((candidate) => candidate.id === member.id) + dir];
					if (!other) return;
					const indexA = current.members.findIndex((candidate) => candidate.id === member.id);
					const indexB = current.members.findIndex((candidate) => candidate.id === other.id);
					[current.members[indexA], current.members[indexB]] = [current.members[indexB], current.members[indexA]];
				});
			}
			function removeMember() {
				if (!member) return;
				if (draft.members.length <= 1) {
					window.alert("团队至少需要保留一名成员。");
					return;
				}
				if (!window.confirm(`删除成员「${member.name}」？此操作会在保存后生效。`)) return;
				mutateDraft((current) => {
					current.members = current.members.filter((candidate) => candidate.id !== member.id);
				});
				onClose();
			}
			function removeGroup() {
				if (!group) return;
				if (draft.groups.length <= 1) {
					window.alert("团队至少需要保留一个分组。");
					return;
				}
				const affected = draft.members.filter((candidate) => candidate.groupId === group.id).length;
				const message = affected > 0 ? `删除分组「${group.title}」？其中的 ${affected} 名成员会移动到其他分组，保存后生效。` : `删除分组「${group.title}」？保存后生效。`;
				if (!window.confirm(message)) return;
				mutateDraft((current) => {
					const other = current.groups.find((candidate) => candidate.id !== group.id);
					if (!other) return;
					for (const candidate of current.members) if (candidate.groupId === group.id) candidate.groupId = other.id;
					current.groups = current.groups.filter((candidate) => candidate.id !== group.id);
				});
				onClose();
			}
			function moveGroup(dir) {
				if (!group) return;
				mutateDraft((current) => {
					const index = current.groups.findIndex((candidate) => candidate.id === group.id);
					const target = index + dir;
					if (target < 0 || target >= current.groups.length) return;
					[current.groups[index], current.groups[target]] = [current.groups[target], current.groups[index]];
				});
			}
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "dto-modal-backdrop",
				onMouseDown: (event) => {
					if (event.target === event.currentTarget) onClose();
				},
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dto-modal",
					role: "dialog",
					"aria-modal": "true",
					"aria-label": "节点编辑",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-head",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dto-modal-title",
								children: selected.kind === "root" ? "主控（根节点）" : selected.kind === "group" ? "职责分组" : "成员设置"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dto-icon-btn",
								onClick: onClose,
								"aria-label": "关闭",
								children: "✕"
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-body",
							children: [
								selected.kind === "root" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-inspector",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice",
											style: { marginBottom: 12 },
											children: "根节点的首选模型始终是当前会话在输入框里选择的模型；预设只负责给它安排兜底模型链。模型切换由宿主侧完成，不会写进团队提示词。"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", { children: "当前会话模型" }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													style: { fontSize: 12.5 },
													children: rootModel ? modelLabel(rootModel) : "未检测到在线主模型（由输入框决定）"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dto-hint",
													children: "下一轮用户请求会重新从输入框当前模型开始。"
												})
											]
										}),
										runtime && rootNode ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LiveBox, {
											nodeKey: "root",
											node: rootNode,
											modelLabel,
											openModelPicker,
											onOverride
										}) : null,
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", { children: "根节点兜底模型链（按优先级）" }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ChainEditor, {
													chain: draft.rootFallback,
													emptyText: "未配置兜底模型：主控的模型遇到额度或容量故障时会直接失败。",
													addTitle: "添加根节点兜底模型",
													modelLabel,
													onChange: (next) => mutateDraft((current) => {
														current.rootFallback = next;
													}),
													openModelPicker
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dto-hint",
													children: "仅当当前模型触发限额、额度耗尽、模型不可用/过载，或重试后仍被限流时，才按顺序顺延。"
												})
											]
										})
									]
								}) : null,
								selected.kind === "group" && group ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-inspector",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice",
											style: { marginBottom: 12 },
											children: "分组标题只用于脑图归类和团队提示词中的职责分组；它不算成员、不能配置模型，也不产生上下级分派关系。"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												htmlFor: "dto-group-title",
												children: "分组标题"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												id: "dto-group-title",
												className: "dto-input",
												value: group.title,
												placeholder: "例如：研发、评审",
												onChange: (event) => {
													const value = event.target.value;
													mutateDraft((current) => {
														const target = current.groups.find((candidate) => candidate.id === group.id);
														if (target) target.title = value;
													});
												}
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", { children: "这个分组中的成员" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "dto-hint",
												children: draft.members.filter((candidate) => candidate.groupId === group.id).map((candidate) => candidate.name || "未命名成员").join("、") || "暂无成员"
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-editor-row",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm",
													onClick: () => moveGroup(-1),
													children: "↑ 上移分组"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm",
													onClick: () => moveGroup(1),
													children: "↓ 下移分组"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "dto-spacer" }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm dto-btn-danger",
													onClick: removeGroup,
													children: "删除分组"
												})
											]
										})
									]
								}) : null,
								selected.kind === "member" && member ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-inspector",
									children: [
										runtime && memberNode ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LiveBox, {
											nodeKey: member.id,
											node: memberNode,
											modelLabel,
											openModelPicker,
											onOverride
										}) : null,
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-inspector-grid",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-field",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
													htmlFor: "dto-member-name",
													children: "名称"
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
													id: "dto-member-name",
													className: "dto-input",
													value: member.name,
													placeholder: "例如：后端开发",
													onChange: (event) => patchMember((target) => {
														target.name = event.target.value;
													})
												})]
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-field",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
													htmlFor: "dto-member-group",
													children: "职责分组"
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
													id: "dto-member-group",
													className: "dto-select",
													value: member.groupId,
													onChange: (event) => patchMember((target) => {
														target.groupId = event.target.value;
													}),
													children: draft.groups.map((candidate) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
														value: candidate.id,
														children: candidate.title
													}, candidate.id))
												})]
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-hint",
											style: { marginBottom: 10 },
											children: [
												"派发名：",
												member.dispatchName ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", { children: member.dispatchName }) : "保存时自动生成",
												"。主控会用这个名称创建原生成员；派发名不是成员之间的上下级关系。"
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												htmlFor: "dto-member-role",
												children: "职责说明"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
												id: "dto-member-role",
												className: "dto-textarea",
												value: member.role,
												placeholder: "这个成员负责什么、对什么结果负责。",
												onChange: (event) => patchMember((target) => {
													target.role = event.target.value;
												})
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												htmlFor: "dto-member-deliverables",
												children: "交付物与完成标准"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
												id: "dto-member-deliverables",
												className: "dto-textarea",
												value: member.deliverables,
												placeholder: "可留空：主控会结合具体任务补充，并写进委派。",
												onChange: (event) => patchMember((target) => {
													target.deliverables = event.target.value;
												})
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												htmlFor: "dto-member-boundaries",
												children: "工作边界 / 禁止事项"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
												id: "dto-member-boundaries",
												className: "dto-textarea",
												value: member.boundaries,
												placeholder: "可留空：主控会结合具体任务补充，并写进委派。",
												onChange: (event) => patchMember((target) => {
													target.boundaries = event.target.value;
												})
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-field",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", { children: "模型优先级链（独立策略）" }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ChainEditor, {
													chain: member.models,
													emptyText: "不配置模型时，继承主控的完整策略：当前会话模型 + 根节点兜底链。",
													addTitle: `为「${member.name || "成员"}」添加模型`,
													modelLabel,
													onChange: (next) => patchMember((target) => {
														target.models = next;
													}),
													openModelPicker
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dto-hint",
													children: "成员模型按链顺序兜底；不写进团队提示词。根节点策略变化时，未配置独立链的成员会跟随主控。"
												})
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-editor-row",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm",
													onClick: () => moveMember(-1),
													children: "↑ 上移"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm",
													onClick: () => moveMember(1),
													children: "↓ 下移"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "dto-spacer" }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm dto-btn-danger",
													onClick: removeMember,
													children: "删除成员"
												})
											]
										})
									]
								}) : null
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-foot",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-hint",
								children: "改动先保存在编辑草稿中，点击保存后生效。"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dto-btn dto-btn-primary",
								onClick: onClose,
								children: "完成"
							})]
						})
					]
				})
			});
		}
		//#endregion
		//#region src/client/ModelPicker.tsx
		function fullName(info) {
			return `${info.providerName} / ${info.name}`;
		}
		function ModelPicker(props) {
			const { title, groups, loading, error, exclude, onPick, onClose } = props;
			const [query, setQuery] = (0, react.useState)("");
			const [expanded, setExpanded] = (0, react.useState)(null);
			const inputRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				inputRef.current?.focus();
				const onKey = (event) => {
					if (event.key === "Escape") onClose();
				};
				document.addEventListener("keydown", onKey);
				return () => document.removeEventListener("keydown", onKey);
			}, [onClose]);
			const filtered = (0, react.useMemo)(() => {
				const q = query.trim().toLowerCase();
				if (!q) return groups;
				return groups.map((group) => ({
					...group,
					models: group.models.filter((model) => {
						return `${group.name} ${model.providerName} ${model.id} ${model.name}`.toLowerCase().includes(q);
					})
				})).filter((group) => group.models.length > 0);
			}, [groups, query]);
			function pick(info, effort) {
				const ref = {
					provider: info.provider,
					model: info.id
				};
				if (effort) ref.reasoningEffort = effort;
				let label = fullName(info);
				if (effort) {
					const effortInfo = info.efforts.find((candidate) => candidate.id === effort);
					label += ` · ${effortInfo?.name ?? effort}`;
				}
				onPick(ref, label);
			}
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "dto-modal-backdrop",
				onMouseDown: (event) => {
					if (event.target === event.currentTarget) onClose();
				},
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dto-modal dto-modal-wide",
					role: "dialog",
					"aria-modal": "true",
					"aria-label": title,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-head",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dto-modal-title",
								children: title
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dto-icon-btn",
								onClick: onClose,
								"aria-label": "关闭",
								children: "✕"
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dto-modal-body",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dto-model-picker",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										ref: inputRef,
										className: "dto-input",
										placeholder: "搜索模型或 provider…",
										value: query,
										onChange: (event) => setQuery(event.target.value)
									}),
									loading ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-hint",
										children: "正在读取模型列表…"
									}) : null,
									error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-inline-error",
										children: error
									}) : null,
									!loading && !error && filtered.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-hint",
										children: "没有匹配的模型。"
									}) : null,
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-model-picker-list",
										role: "listbox",
										"aria-label": "可选模型",
										children: filtered.map((group) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-model-group-label",
											children: group.name
										}), group.models.map((model) => {
											const key = `${model.provider}/${model.id}`;
											const excluded = exclude?.has(key);
											const isExpanded = expanded === key;
											return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
												type: "button",
												className: `dto-model-row${isExpanded ? " dto-model-row-active" : ""}`,
												disabled: excluded,
												title: excluded ? "这个模型已经在该优先级链中" : model.description ?? fullName(model),
												onClick: () => {
													if (model.efforts.length > 0) setExpanded(isExpanded ? null : key);
													else pick(model);
												},
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "dto-model-name",
													children: [model.name, model.efforts.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-hint",
														children: " · 可选思考强度"
													}) : null]
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "dto-model-sub",
													children: [
														model.providerName,
														model.description ? ` · ${model.description}` : "",
														excluded ? " · 已选" : ""
													]
												})]
											}), isExpanded ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-effort-row",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-effort-chip",
													onClick: () => pick(model),
													children: "模型默认"
												}), model.efforts.map((effort) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
													type: "button",
													className: "dto-effort-chip",
													title: effort.description ?? effort.name,
													onClick: () => pick(model, effort.id),
													children: [effort.name || effort.id, model.defaultEffort === effort.id ? "（默认）" : ""]
												}, effort.id))]
											}) : null] }, key);
										})] }, group.id))
									})
								]
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-foot",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-hint",
								children: "模型按 provider 的当前可用列表显示；不可用模型不会出现。"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dto-btn",
								onClick: onClose,
								children: "取消"
							})]
						})
					]
				})
			});
		}
		//#endregion
		//#region src/client/styles.ts
		const CSS = `
.dto-root {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 420px;
  /* The host theme's border tokens are barely visible at panel scale. Derive
     stronger outlines from the primary label color so they stay readable in
     both light and dark themes without hard-coding a light-only gray. */
  --dto-border-l1: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 30%, transparent);
  --dto-border-l2: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 50%, transparent);
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-base, #ffffff);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  overflow: hidden;
}
.dto-root *, .dto-root *::before, .dto-root *::after { box-sizing: border-box; }
.dto-loading, .dto-error {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px;
  color: var(--dsw-alias-label-secondary, #667085);
  text-align: center;
}
.dto-error { color: var(--dsw-alias-state-error-primary, #b42318); }
.dto-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1));
  flex: none;
  min-height: 48px;
  background: var(--dsw-alias-bg-base, #fff);
}
.dto-toolbar-title { font-weight: 650; font-size: 14px; display: flex; align-items: center; gap: 7px; }
.dto-toolbar-title svg { color: var(--dsw-alias-brand-primary, #2f6fed); flex: none; }
.dto-toolbar-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.dto-spacer { flex: 1; }
.dto-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background .12s ease, border-color .12s ease, opacity .12s ease;
}
.dto-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-color: var(--dto-border-l2, rgba(16,24,40,.22)); }
.dto-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 1px; }
.dto-btn:disabled { opacity: .45; cursor: not-allowed; }
.dto-btn-primary {
  background: var(--dsw-alias-brand-primary, #2f6fed);
  border-color: var(--dsw-alias-brand-primary, #2f6fed);
  color: #fff;
}
.dto-btn-primary:hover:not(:disabled) { filter: brightness(0.95); background: var(--dsw-alias-brand-primary, #2f6fed); border-color: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-btn-ghost { background: transparent; border-color: transparent; }
.dto-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-color: transparent; }
.dto-btn-danger { color: var(--dsw-alias-state-error-primary, #b42318); }
.dto-btn-sm { min-height: 25px; padding: 0 8px; font-size: 12px; border-radius: 7px; }
.dto-btn-icon { min-width: 28px; padding: 0 6px; font-size: 14px; line-height: 1; }
.dto-icon-btn {
  appearance: none; border: 0; background: transparent; color: inherit;
  width: 24px; height: 24px; border-radius: 6px; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; font-size: 13px;
}
.dto-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #eef1f5); }
.dto-icon-btn:disabled { opacity: .35; cursor: not-allowed; }
.dto-input, .dto-textarea, .dto-select {
  width: 100%;
  font: inherit;
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 8px;
  padding: 7px 9px;
  outline: none;
}
.dto-input:focus, .dto-textarea:focus, .dto-select:focus { border-color: var(--dsw-alias-brand-primary, #2f6fed); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 16%, transparent); }
.dto-textarea { resize: vertical; min-height: 72px; line-height: 1.55; }
.dto-input::placeholder, .dto-textarea::placeholder { color: var(--dsw-alias-label-secondary, #98a2b3); }
.dto-field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 12px; }
.dto-field > label, .dto-label { font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); font-weight: 550; display: flex; align-items: center; gap: 6px; }
.dto-hint { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #667085); line-height: 1.5; }
.dto-badge {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 6px; border-radius: 999px; font-size: 10.5px; line-height: 1.55;
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12));
  background: var(--dsw-alias-bg-layer-2, #eef1f5);
  color: var(--dsw-alias-label-secondary, #667085);
  white-space: nowrap;
}
.dto-badge-primary { color: var(--dsw-alias-brand-primary, #2f6fed); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 9%, transparent); }
.dto-badge-success { color: var(--dsw-alias-state-success-primary, #067647); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #067647) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #067647) 8%, transparent); }
.dto-badge-warn { color: var(--dsw-alias-state-warn-primary, #b54708); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 8%, transparent); }
.dto-badge-error { color: var(--dsw-alias-state-error-primary, #b42318); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 8%, transparent); }
.dto-content { flex: 1; min-height: 0; overflow: auto; }
.dto-home { padding: 14px 14px 24px; display: flex; flex-direction: column; gap: 16px; }
.dto-hero { padding: 4px 2px 0; }
.dto-hero h2 { font-size: 17px; margin: 0 0 4px; font-weight: 650; letter-spacing: -.01em; }
.dto-hero p { margin: 0; color: var(--dsw-alias-label-secondary, #667085); font-size: 12.5px; }
.dto-notice { padding: 9px 10px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12)); border-radius: 9px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; }
.dto-notice-warn { color: var(--dsw-alias-state-warn-primary, #b54708); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 7%, transparent); }
.dto-notice-error { color: var(--dsw-alias-state-error-primary, #b42318); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 7%, transparent); }
.dto-section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.dto-section-head h3 { margin: 0; font-size: 13px; font-weight: 650; }
.dto-section-head .dto-hint { margin-left: auto; text-align: right; }
.dto-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
.dto-card {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12));
  border-radius: 11px; background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  min-height: 118px; position: relative;
}
.dto-card-active { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 65%, transparent); }
.dto-card-main { flex: 1; cursor: pointer; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.dto-card-main:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 2px; border-radius: 7px; }
.dto-card-name { font-weight: 650; font-size: 13.5px; overflow-wrap: anywhere; }
.dto-card-desc { color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.dto-card-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; color: var(--dsw-alias-label-secondary, #667085); font-size: 11.5px; }
.dto-card-actions { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; padding-top: 2px; }
.dto-empty {
  border: 1px dashed var(--dto-border-l2, rgba(16,24,40,.2));
  border-radius: 11px; padding: 22px 16px; text-align: center; color: var(--dsw-alias-label-secondary, #667085);
}
.dto-empty strong { display: block; color: var(--dsw-alias-label-primary, #1f2328); margin-bottom: 4px; font-weight: 600; }
.dto-live-card { border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12)); border-radius: 11px; background: var(--dsw-alias-bg-base, #fff); overflow: hidden; }
.dto-live-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); flex-wrap: wrap; }
.dto-live-title { font-weight: 650; }
.dto-live-body { padding: 8px 12px 10px; display: flex; flex-direction: column; gap: 2px; }
.dto-live-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.07)); flex-wrap: wrap; }
.dto-live-row:last-child { border-bottom: 0; }
.dto-live-name { font-weight: 550; min-width: 82px; }
.dto-live-model { color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; overflow-wrap: anywhere; }
.dto-live-actions { margin-left: auto; display: flex; gap: 4px; flex-wrap: wrap; }
.dto-editor { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.dto-editor-head { padding: 10px 12px 0; display: flex; flex-direction: column; gap: 8px; flex: none; }
.dto-editor-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dto-name-input { flex: 1; min-width: 140px; font-size: 14px; font-weight: 600; }
.dto-desc-input { margin-top: -2px; }
.dto-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); padding: 0 4px; margin-top: 2px; }
.dto-tab {
  appearance: none; background: transparent; border: 0; border-bottom: 2px solid transparent;
  color: var(--dsw-alias-label-secondary, #667085); font: inherit; font-size: 12.5px;
  padding: 8px 10px; cursor: pointer; margin-bottom: -1px;
}
.dto-tab:hover { color: var(--dsw-alias-label-primary, #1f2328); }
.dto-tab.dto-tab-active { color: var(--dsw-alias-brand-primary, #2f6fed); border-bottom-color: var(--dsw-alias-brand-primary, #2f6fed); font-weight: 600; }
.dto-editor-body { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
.dto-map-shell { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.dto-map-toolbar { display: flex; align-items: center; gap: 6px; padding: 8px 12px; flex-wrap: wrap; flex: none; }
.dto-map-toolbar .dto-hint { flex: 1; min-width: 80px; }
.dto-map-viewport {
  flex: 1; min-height: 210px; overflow: hidden; position: relative;
  margin: 0 10px 10px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1));
  border-radius: 11px;
  background:
    radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--dsw-alias-label-secondary, #667085) 16%, transparent) 1px, transparent 0) 0 0 / 18px 18px,
    var(--dsw-alias-bg-layer-1, #f7f8fa);
  cursor: grab;
  touch-action: none;
}
.dto-map-viewport.dragging { cursor: grabbing; }
.dto-map-stage { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
.dto-map-svg { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
.dto-map-link { stroke: var(--dto-border-l2, rgba(16,24,40,.22)); stroke-width: 1.4; fill: none; }
.dto-map-node {
  position: absolute; border-radius: 10px;
  background: var(--dsw-alias-bg-base, #fff);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  box-shadow: 0 1px 3px rgba(16,24,40,.06), 0 4px 12px rgba(16,24,40,.04);
  color: var(--dsw-alias-label-primary, #1f2328);
  padding: 8px 9px; cursor: pointer; user-select: none;
  display: flex; flex-direction: column; gap: 3px; overflow: hidden;
  transition: border-color .12s ease, box-shadow .12s ease;
}
.dto-map-node:hover { border-color: var(--dto-border-l2, rgba(16,24,40,.26)); }
.dto-map-node.dto-selected { border-color: var(--dsw-alias-brand-primary, #2f6fed); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 20%, transparent), 0 4px 12px rgba(16,24,40,.08); }
.dto-map-node[draggable="true"] { cursor: grab; }
.dto-node-root { background: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 8%, var(--dsw-alias-bg-base, #fff)); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 50%, transparent); }
.dto-node-group { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-style: dashed; }
.dto-node-group .dto-node-title { font-weight: 600; }
.dto-node-head { display: flex; align-items: center; gap: 4px; min-width: 0; }
.dto-node-title { font-weight: 600; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
.dto-node-role { font-size: 11px; line-height: 1.38; color: var(--dsw-alias-label-secondary, #667085); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.dto-node-meta { margin-top: auto; display: flex; align-items: center; gap: 4px; flex-wrap: wrap; font-size: 10.5px; color: var(--dsw-alias-label-secondary, #667085); min-width: 0; }
.dto-node-model { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.dto-node-running { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary, #12b76a); flex: none; }
.dto-node-plus { margin-left: auto; }
.dto-node-count { font-size: 10.5px; color: var(--dsw-alias-label-secondary, #667085); font-weight: 400; white-space: nowrap; }
.dto-zoom-controls { display: flex; align-items: center; gap: 2px; margin-left: auto; }
.dto-prompt-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 12px; gap: 8px; overflow: auto; }
.dto-prompt-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dto-prompt-head .dto-hint { flex: 1; min-width: 90px; }
.dto-prompt-area {
  flex: 1; min-height: 300px; width: 100%; resize: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; line-height: 1.6; tab-size: 2;
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  color: var(--dsw-alias-label-primary, #1f2328);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 9px; padding: 10px; outline: none;
}
.dto-prompt-area:focus { border-color: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-modal-backdrop {
  position: absolute; inset: 0; z-index: 50;
  background: rgba(15,23,42,.38);
  display: flex; align-items: center; justify-content: center; padding: 14px;
}
.dto-modal {
  width: min(100%, 520px); max-height: 88%; min-height: 0;
  background: var(--dsw-alias-bg-base, #fff);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 13px;
  box-shadow: 0 18px 50px rgba(15,23,42,.22);
  display: flex; flex-direction: column; overflow: hidden;
}
.dto-modal-wide { width: min(100%, 620px); }
.dto-modal-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); flex: none; }
.dto-modal-title { font-weight: 650; font-size: 14px; flex: 1; }
.dto-modal-body { padding: 12px 14px; overflow: auto; min-height: 0; flex: 1; }
.dto-modal-foot { padding: 10px 14px; border-top: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); display: flex; gap: 8px; justify-content: flex-end; align-items: center; flex-wrap: wrap; flex: none; }
.dto-modal-foot .dto-hint { margin-right: auto; }
.dto-chain { display: flex; flex-direction: column; gap: 6px; }
.dto-chain-empty { padding: 9px 10px; border: 1px dashed var(--dto-border-l2, rgba(16,24,40,.2)); border-radius: 8px; color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; line-height: 1.5; }
.dto-chain-item { display: flex; align-items: center; gap: 6px; padding: 6px 7px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); }
.dto-chain-index { width: 18px; height: 18px; border-radius: 50%; flex: none; display: inline-flex; align-items: center; justify-content: center; background: var(--dsw-alias-bg-layer-2, #eef1f5); color: var(--dsw-alias-label-secondary, #667085); font-size: 10.5px; font-weight: 600; }
.dto-chain-label { flex: 1; min-width: 0; font-size: 12px; overflow-wrap: anywhere; }
.dto-chain-pick {
  appearance: none; display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
  margin: -2px 0; padding: 3px 6px; border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: inherit; font: inherit; font-size: 12px; text-align: left;
  cursor: pointer; transition: background .12s ease, border-color .12s ease;
}
.dto-chain-pick:hover { background: var(--dsw-alias-bg-base, #fff); border-color: var(--dto-border-l2, rgba(16,24,40,.36)); }
.dto-chain-pick:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 1px; }
.dto-chain-label small { display: block; color: var(--dsw-alias-label-secondary, #667085); font-size: 10.5px; }
.dto-chain-actions { display: flex; gap: 1px; flex: none; }
.dto-chain-add { margin-top: 6px; }
.dto-inspector { display: flex; flex-direction: column; gap: 2px; }
.dto-inspector-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 10px; }
.dto-live-box { border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); border-radius: 9px; padding: 9px 10px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); margin-bottom: 12px; }
.dto-live-box-title { font-weight: 600; font-size: 12px; margin-bottom: 5px; display: flex; align-items: center; gap: 6px; }
.dto-live-box-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.dto-live-box-actions { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.dto-model-picker { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.dto-model-picker-list { display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; max-height: 330px; padding-right: 2px; }
.dto-model-group-label { font-size: 11px; font-weight: 650; color: var(--dsw-alias-label-secondary, #667085); padding: 8px 4px 3px; text-transform: none; letter-spacing: .02em; }
.dto-model-row { border: 1px solid transparent; border-radius: 8px; background: transparent; padding: 6px 7px; cursor: pointer; text-align: left; font: inherit; color: inherit; display: flex; flex-direction: column; gap: 2px; }
.dto-model-row:hover, .dto-model-row.dto-model-row-active { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-color: var(--dto-border-l1, rgba(16,24,40,.1)); }
.dto-model-name { font-weight: 550; font-size: 12.5px; }
.dto-model-sub { font-size: 11px; color: var(--dsw-alias-label-secondary, #667085); overflow-wrap: anywhere; }
.dto-effort-row { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 0 6px 7px; }
.dto-effort-chip { appearance: none; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14)); background: var(--dsw-alias-bg-base, #fff); color: inherit; border-radius: 7px; padding: 3px 8px; font: inherit; font-size: 11.5px; cursor: pointer; }
.dto-effort-chip:hover { border-color: var(--dsw-alias-brand-primary, #2f6fed); color: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-diff-box { border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12)); border-radius: 8px; overflow: auto; max-height: 300px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; line-height: 1.55; }
.dto-diff-line { white-space: pre-wrap; overflow-wrap: anywhere; padding: 0 8px; min-height: 18px; }
.dto-diff-add { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #12b76a) 14%, transparent); color: var(--dsw-alias-state-success-primary, #067647); }
.dto-diff-del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 11%, transparent); color: var(--dsw-alias-state-error-primary, #b42318); }
.dto-diff-same { color: var(--dsw-alias-label-secondary, #667085); }
.dto-change-list { margin: 0 0 10px; padding-left: 18px; color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; }
.dto-change-list li { margin: 2px 0; overflow-wrap: anywhere; }
.dto-status-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary, #98a2b3); }
.dto-status-dot.fallback { background: var(--dsw-alias-state-warn-primary, #f79009); }
.dto-status-dot.pinned { background: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-status-dot.primary { background: var(--dsw-alias-state-success-primary, #12b76a); }
.dto-toast {
  position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%);
  z-index: 80; max-width: min(92%, 460px);
  display: flex; align-items: center; gap: 8px;
  padding: 8px 12px; border-radius: 9px;
  background: var(--dsw-alias-bg-overlay, #1f2937);
  color: #fff; font-size: 12px; box-shadow: 0 8px 24px rgba(15,23,42,.25);
  overflow-wrap: anywhere;
}
.dto-toast.error { background: var(--dsw-alias-state-error-primary, #b42318); }
.dto-toast.success { background: var(--dsw-alias-state-success-primary, #067647); }
.dto-inline-error { color: var(--dsw-alias-state-error-primary, #b42318); font-size: 12px; overflow-wrap: anywhere; }
.dto-hidden { display: none !important; }
.dto-auto-follow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 0 0 12px; padding: 9px 11px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); }
.dto-switch { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); cursor: pointer; user-select: none; }
.dto-switch input { width: 15px; height: 15px; accent-color: var(--dsw-alias-brand-primary, #2f6fed); cursor: pointer; }
.dto-session-sync-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: space-between; margin-bottom: 8px; padding: 9px 11px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 7%, transparent); color: var(--dsw-alias-state-warn-primary, #b54708); font-size: 12px; overflow-wrap: anywhere; }
.dto-live-footer { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 9px 12px; border-top: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); background: var(--dsw-alias-bg-layer-1, #f7f8fa); }
.dto-live-footer .dto-hint { flex-basis: 100%; }
@media (max-width: 520px) {
  .dto-inspector-grid { grid-template-columns: 1fr; }
  .dto-toolbar { padding: 8px 9px; }
  .dto-home { padding: 10px 10px 20px; }
}
`;
		//#endregion
		//#region src/client/diff.ts
		/** Line-level LCS diff for the prompt-sync confirmation preview. */
		function lineDiff(before, after) {
			const a = String(before ?? "").split("\n");
			const b = String(after ?? "").split("\n");
			if (before === after) return a.map((text) => ({
				type: "same",
				text
			}));
			const n = a.length;
			const m = b.length;
			if (n * m > 2e6) return [...a.map((text) => ({
				type: "del",
				text
			})), ...b.map((text) => ({
				type: "add",
				text
			}))];
			const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
			for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
			const out = [];
			let i = 0;
			let j = 0;
			while (i < n && j < m) if (a[i] === b[j]) {
				out.push({
					type: "same",
					text: a[i]
				});
				i += 1;
				j += 1;
			} else if (dp[i + 1][j] >= dp[i][j + 1]) {
				out.push({
					type: "del",
					text: a[i]
				});
				i += 1;
			} else {
				out.push({
					type: "add",
					text: b[j]
				});
				j += 1;
			}
			while (i < n) {
				out.push({
					type: "del",
					text: a[i]
				});
				i += 1;
			}
			while (j < m) {
				out.push({
					type: "add",
					text: b[j]
				});
				j += 1;
			}
			if (!out.some((line) => line.type !== "same")) return out;
			const kept = [];
			let sameRun = [];
			const flushRun = (isEdge) => {
				if (sameRun.length <= 6) kept.push(...sameRun);
				else if (isEdge) kept.push(...sameRun.slice(0, 3), {
					type: "same",
					text: `…（省略 ${sameRun.length - 6} 行未改动）…`
				}, ...sameRun.slice(-3));
				else kept.push(sameRun[0], {
					type: "same",
					text: `…（省略 ${sameRun.length - 2} 行未改动）…`
				}, sameRun[sameRun.length - 1]);
				sameRun = [];
			};
			for (let index = 0; index < out.length; index += 1) {
				const line = out[index];
				if (line.type === "same") sameRun.push(line);
				else {
					flushRun(index - sameRun.length === 0);
					kept.push(line);
				}
			}
			flushRun(true);
			return kept;
		}
		//#endregion
		//#region src/client/App.tsx
		function sessionPresetFromBinding(binding) {
			return {
				schemaVersion: binding?.schemaVersion ?? 1,
				id: binding?.presetId ?? "session-team",
				name: binding?.name ?? "",
				description: binding?.description ?? "",
				groups: clone(binding?.groups ?? []),
				members: clone(binding?.members ?? []).map((member) => ({
					role: "",
					deliverables: "",
					boundaries: "",
					...member
				})),
				rootFallback: clone(binding?.rootFallback ?? []),
				prompt: binding?.prompt ?? "",
				promptMode: binding?.promptMode === "manual" ? "manual" : "auto",
				revision: binding?.revision ?? 1,
				updatedAt: binding?.updatedAt
			};
		}
		function clone(value) {
			return JSON.parse(JSON.stringify(value));
		}
		function localId(prefix) {
			return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
		}
		function uniqueMemberName(existing, base = "新成员") {
			const names = new Set(existing.map((member) => member.name));
			if (!names.has(base)) return base;
			let index = 2;
			while (names.has(`${base} ${index}`)) index += 1;
			return `${base} ${index}`;
		}
		function changeSummary(change) {
			switch (change?.kind) {
				case "changed": return `修改 ${change.target}`;
				case "group-added": return `新增分组「${change.target}」`;
				case "group-removed": return `删除分组「${change.target}」`;
				case "group-renamed": return `分组改名「${change.before}」→「${change.after}」`;
				case "group-order-changed": return "分组顺序调整";
				case "member-added": return `新增成员「${change.member?.name ?? change.target}」`;
				case "member-removed": return `删除成员「${change.member?.name ?? change.target}」`;
				case "member-renamed": return `成员改名「${change.before}」→「${change.after}」`;
				case "member-moved": return `成员「${change.target}」换分组：${change.before || "（无）"} → ${change.after || "（无）"}`;
				case "member-order-changed": return "成员顺序调整";
				default: return `${change?.kind ?? "变更"}：${change?.target ?? ""}`;
			}
		}
		function BrandMark() {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: "19",
				height: "19",
				viewBox: "0 0 36 36",
				fill: "none",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "18",
						cy: "8",
						r: "4",
						fill: "currentColor"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "10",
						cy: "24",
						r: "4",
						fill: "currentColor",
						opacity: "0.72"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "26",
						cy: "24",
						r: "4",
						fill: "currentColor",
						opacity: "0.72"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						d: "M18 12v5M18 17l-6 4M18 17l6 4",
						stroke: "currentColor",
						strokeWidth: "1.7",
						strokeLinecap: "round",
						opacity: "0.65"
					})
				]
			});
		}
		function statusDot(status) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: `dto-status-dot ${status ?? ""}`,
				"aria-hidden": "true"
			});
		}
		function statusText(status) {
			if (status === "fallback") return "降级";
			if (status === "pinned") return "固定";
			if (status === "primary") return "首选";
			return "";
		}
		function PromptDiffModal(props) {
			const { state, before, saving, onCancel, onAccept } = props;
			const lines = (0, react.useMemo)(() => lineDiff(before, state.proposedPrompt), [before, state.proposedPrompt]);
			(0, react.useEffect)(() => {
				const onKey = (event) => {
					if (event.key === "Escape" && !saving) onCancel();
				};
				document.addEventListener("keydown", onKey);
				return () => document.removeEventListener("keydown", onKey);
			}, [onCancel, saving]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "dto-modal-backdrop",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dto-modal dto-modal-wide",
					role: "dialog",
					"aria-modal": "true",
					"aria-label": "提示词同步预览",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-head",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dto-modal-title",
								children: "提示词同步预览"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dto-badge",
								children: state.mode === "llm" ? "读取现有提示词后增量修改" : "按最新编排自动生成"
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-body",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dto-hint",
									style: { marginBottom: 10 },
									children: state.mode === "llm" ? "已读取你当前的手写提示词，只针对本次节点/职责差异做了修改，其余手写内容保留。确认后才会写入并保存。" : "团队配置有改动，已按当前编排重新生成提示词。确认后才会写入并保存；如果你之前手改过提示词，可取消并到“团队提示词”里手动调整。"
								}),
								state.changes.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
									className: "dto-change-list",
									children: state.changes.map((change, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: changeSummary(change) }, index))
								}) : null,
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dto-diff-box",
									"aria-label": "提示词差异",
									children: lines.map((line, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: `dto-diff-line dto-diff-${line.type}`,
										children: [line.type === "add" ? "+ " : line.type === "del" ? "− " : "  ", line.text]
									}, index))
								})
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal-foot",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dto-hint",
									children: "还没保存；只有点击“应用并保存”才会生效。"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dto-btn",
									onClick: onCancel,
									disabled: saving,
									children: "取消"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dto-btn dto-btn-primary",
									onClick: onAccept,
									disabled: saving,
									children: saving ? "保存中…" : "应用并保存"
								})
							]
						})
					]
				})
			});
		}
		function App({ sessionId }) {
			const store = useStore();
			const intent = store.intents[sessionId] ?? null;
			const live = store.live[sessionId] ?? null;
			const [data, setData] = (0, react.useState)(null);
			const dataRef = (0, react.useRef)(null);
			const [loading, setLoading] = (0, react.useState)(true);
			const [loadError, setLoadError] = (0, react.useState)(null);
			const [models, setModels] = (0, react.useState)([]);
			const [modelsLoading, setModelsLoading] = (0, react.useState)(true);
			const [modelsError, setModelsError] = (0, react.useState)(null);
			const [editor, setEditor] = (0, react.useState)(null);
			const editorRef = (0, react.useRef)(null);
			editorRef.current = editor;
			dataRef.current = data;
			const [saving, setSaving] = (0, react.useState)(false);
			const [applyingId, setApplyingId] = (0, react.useState)(null);
			const [duplicatingId, setDuplicatingId] = (0, react.useState)(null);
			const [picker, setPicker] = (0, react.useState)(null);
			const [promptSync, setPromptSync] = (0, react.useState)(null);
			const [promptFailure, setPromptFailure] = (0, react.useState)(null);
			const [reapplyInfo, setReapplyInfo] = (0, react.useState)(null);
			const [settingBusy, setSettingBusy] = (0, react.useState)(false);
			const [autoFollowPending, setAutoFollowPending] = (0, react.useState)(null);
			const [syncPreview, setSyncPreview] = (0, react.useState)(null);
			const [syncRegenerating, setSyncRegenerating] = (0, react.useState)(false);
			const [freezeDialog, setFreezeDialog] = (0, react.useState)(null);
			const [freezeBusy, setFreezeBusy] = (0, react.useState)(false);
			const [saveAsDialog, setSaveAsDialog] = (0, react.useState)(null);
			const [toast, setToast] = (0, react.useState)(null);
			const toastIdRef = (0, react.useRef)(0);
			const lastIntentRef = (0, react.useRef)(null);
			const showToast = (0, react.useCallback)((message, kind = "info") => {
				setToast({
					id: ++toastIdRef.current,
					message,
					kind
				});
			}, []);
			(0, react.useEffect)(() => {
				if (!toast) return void 0;
				const timer = window.setTimeout(() => {
					setToast((current) => current?.id === toast.id ? null : current);
				}, toast.kind === "error" ? 5200 : 3200);
				return () => window.clearTimeout(timer);
			}, [toast]);
			const refreshState = (0, react.useCallback)(async () => {
				const response = await getState(sessionId);
				if (response.ok) {
					setData(response);
					dataRef.current = response;
					setLoadError(null);
					setLive(sessionId, {
						runtime: response.runtime ?? null,
						session: response.session ?? null,
						active: response.active ?? null,
						sessionTeam: response.sessionTeam ?? null
					});
					return response;
				}
				setLoadError(response.error || "读取团队数据失败");
				return null;
			}, [sessionId]);
			const loadModels = (0, react.useCallback)(async (refresh = false) => {
				setModelsLoading(true);
				const response = await getModels(refresh);
				if (response.ok) {
					setModels(Array.isArray(response.groups) ? response.groups : []);
					setModelsError(null);
				} else setModelsError(response.error || "读取模型列表失败");
				setModelsLoading(false);
			}, []);
			(0, react.useEffect)(() => {
				let alive = true;
				setLoading(true);
				Promise.all([refreshState(), loadModels(false)]).finally(() => {
					if (alive) setLoading(false);
				});
				return () => {
					alive = false;
				};
			}, [
				sessionId,
				refreshState,
				loadModels
			]);
			(0, react.useEffect)(() => {
				if (!live || !Object.prototype.hasOwnProperty.call(live, "active")) return;
				const current = dataRef.current;
				if (!current) return;
				const prev = current.active ?? null;
				const next = live.active ?? null;
				if ((prev?.presetId ?? null) === (next?.presetId ?? null) && (prev?.revision ?? null) === (next?.revision ?? null) && (prev?.name ?? null) === (next?.name ?? null) && (prev?.activatedAt ?? null) === (next?.activatedAt ?? null) && (prev?.updatedAt ?? null) === (next?.updatedAt ?? null) && Boolean(prev?.presetDeleted) === Boolean(next?.presetDeleted)) return;
				const updated = {
					...current,
					active: next
				};
				dataRef.current = updated;
				setData(updated);
			}, [live, data]);
			const modelIndex = (0, react.useMemo)(() => {
				const map = /* @__PURE__ */ new Map();
				for (const group of models) for (const model of group.models) map.set(`${model.provider}/${model.id}`, {
					model,
					groupName: group.name
				});
				return map;
			}, [models]);
			const modelLabel = (0, react.useCallback)((ref) => {
				if (!ref) return "—";
				const info = modelIndex.get(`${ref.provider}/${ref.model}`);
				let label = info ? `${info.model.providerName || info.groupName} / ${info.model.name}` : `${ref.provider}/${ref.model}`;
				if (ref.reasoningEffort) {
					const effort = info?.model.efforts.find((candidate) => candidate.id === ref.reasoningEffort);
					label += ` · ${effort?.name ?? ref.reasoningEffort}`;
				}
				return label;
			}, [modelIndex]);
			const runtime = live?.runtime ?? data?.runtime ?? null;
			const sessionInfo = live?.session ?? data?.session ?? null;
			const busy = Boolean(sessionInfo?.busy);
			const rootModel = sessionInfo?.rootModel ?? runtime?.root?.currentModel ?? null;
			const active = data?.active ?? null;
			const presets = data?.presets ?? [];
			const activePreset = active ? presets.find((preset) => preset.id === active.presetId) ?? null : null;
			const sessionTeam = live?.sessionTeam ?? data?.sessionTeam ?? null;
			const autoFollow = autoFollowPending ?? Boolean(sessionTeam?.autoFollow);
			(0, react.useEffect)(() => {
				if (autoFollowPending === null) return void 0;
				if (sessionTeam?.autoFollow === autoFollowPending) {
					setAutoFollowPending(null);
					return;
				}
				const timer = window.setTimeout(() => setAutoFollowPending(null), 5e3);
				return () => window.clearTimeout(timer);
			}, [sessionTeam, autoFollowPending]);
			function openEditor(preset, isNew, focusName = false, options = {}) {
				setEditor({
					baseline: clone(preset),
					draft: clone(preset),
					isNew,
					tab: "map",
					selected: null,
					dirty: options.dirty ?? isNew,
					focusName,
					...options.origin ? { origin: options.origin } : {},
					...options.scope ? { scope: options.scope } : {},
					...options.sessionUpdatedAt !== void 0 ? { sessionUpdatedAt: options.sessionUpdatedAt } : {}
				});
				setPromptSync(null);
				setPromptFailure(null);
				setReapplyInfo(null);
			}
			const openPresetById = (0, react.useCallback)(async (presetId, focusName = false) => {
				let preset = dataRef.current?.presets?.find((candidate) => candidate.id === presetId);
				if (!preset) preset = (await refreshState())?.presets?.find((candidate) => candidate.id === presetId);
				if (!preset) {
					showToast("找不到这个团队预设，可能已被删除。", "error");
					return;
				}
				openEditor(preset, false, focusName);
			}, [refreshState, showToast]);
			const openSessionEditor = (0, react.useCallback)(async () => {
				const current = (await refreshState())?.active;
				if (!current) {
					showToast("当前会话还没有启用团队预设，无法编辑会话团队。", "error");
					return;
				}
				openEditor(sessionPresetFromBinding(current), false, false, {
					scope: "session",
					sessionUpdatedAt: current.updatedAt
				});
			}, [refreshState, showToast]);
			async function handleIntent(current) {
				if (current.view === "home") {
					setEditor(null);
					setPromptSync(null);
					setPromptFailure(null);
					setReapplyInfo(null);
					return;
				}
				if (current.view === "draft" && current.draft) {
					openEditor(current.draft, true, false);
					showToast("已打开团队草稿；调整并保存后才会进入团队库。");
					return;
				}
				if (current.view === "edit-draft" && current.draft) {
					openEditor(current.draft, false, false, {
						dirty: true,
						origin: "model-edit"
					});
					showToast("已打开模型修改后的团队草稿，核对后点击保存生效。");
					return;
				}
				if (current.view === "preset" && current.presetId) {
					let preset = dataRef.current?.presets?.find((candidate) => candidate.id === current.presetId);
					if (!preset) {
						const response = await getState(sessionId);
						if (response.ok) {
							setData(response);
							dataRef.current = response;
							preset = response.presets?.find((candidate) => candidate.id === current.presetId);
						}
					}
					if (preset) openEditor(preset, false, false);
					else showToast("找不到要打开的团队预设。", "error");
				}
			}
			(0, react.useEffect)(() => {
				if (!intent || loading || !data) return;
				if (lastIntentRef.current === intent.id) return;
				lastIntentRef.current = intent.id;
				const current = intent;
				handleIntent(current).finally(() => clearIntent(sessionId, current.id));
			}, [
				intent,
				loading,
				data,
				sessionId
			]);
			function mutateDraft(mutate) {
				setEditor((current) => {
					if (!current) return current;
					const draft = clone(current.draft);
					mutate(draft);
					return {
						...current,
						draft,
						dirty: true
					};
				});
			}
			function setSelected(selected) {
				setEditor((current) => current ? {
					...current,
					selected
				} : current);
			}
			function setTab(tab) {
				setEditor((current) => current ? {
					...current,
					tab
				} : current);
			}
			function openModelPicker(request) {
				if (models.length === 0 && !modelsLoading) loadModels(false);
				setPicker(request);
			}
			function addGroup() {
				const id = localId("g");
				mutateDraft((draft) => {
					draft.groups.push({
						id,
						title: `分组 ${draft.groups.length + 1}`
					});
				});
				setSelected({
					kind: "group",
					id
				});
			}
			function addMember(groupId) {
				if (!editor) return;
				let chosenGroup = groupId;
				if (!chosenGroup && editor.selected?.kind === "group") chosenGroup = editor.selected.id;
				if (!chosenGroup && editor.selected?.kind === "member") chosenGroup = editor.draft.members.find((member) => member.id === editor.selected?.id)?.groupId;
				if (!chosenGroup) chosenGroup = editor.draft.groups[0]?.id;
				if (!chosenGroup) {
					showToast("请先添加一个分组。", "error");
					return;
				}
				const id = localId("m");
				mutateDraft((draft) => {
					draft.members.push({
						id,
						name: uniqueMemberName(draft.members),
						groupId: chosenGroup,
						role: "",
						deliverables: "",
						boundaries: "",
						models: []
					});
				});
				setSelected({
					kind: "member",
					id
				});
			}
			function onMemberDrop(draggedId, targetId) {
				mutateDraft((draft) => {
					const dragged = draft.members.find((member) => member.id === draggedId);
					const target = draft.members.find((member) => member.id === targetId);
					if (!dragged || !target || dragged.id === target.id) return;
					const targetGroup = target.groupId;
					const without = draft.members.filter((member) => member.id !== dragged.id);
					const targetIndex = without.findIndex((member) => member.id === target.id);
					dragged.groupId = targetGroup;
					without.splice(targetIndex, 0, dragged);
					draft.members = without;
				});
			}
			function onGroupDrop(draggedId, targetId) {
				mutateDraft((draft) => {
					const dragged = draft.groups.find((group) => group.id === draggedId);
					if (!dragged || draggedId === targetId) return;
					const without = draft.groups.filter((group) => group.id !== draggedId);
					const targetIndex = without.findIndex((group) => group.id === targetId);
					if (targetIndex < 0) return;
					without.splice(targetIndex, 0, dragged);
					draft.groups = without;
				});
			}
			function onMemberToGroup(memberId, groupId) {
				mutateDraft((draft) => {
					const member = draft.members.find((candidate) => candidate.id === memberId);
					if (!member || member.groupId === groupId) return;
					if (!draft.groups.some((group) => group.id === groupId)) return;
					member.groupId = groupId;
					draft.members = [...draft.members.filter((candidate) => candidate.id !== memberId), member];
				});
			}
			async function handleOverride(nodeKey, action, model) {
				const response = await overrideModel(sessionId, nodeKey, action, model);
				if (response.ok) {
					showToast(action === "pin" ? "已固定模型（仅当前会话）" : "已恢复首选模型（仅当前会话）", "success");
					await refreshState();
				} else showToast(response.error || "模型操作失败", "error");
			}
			function openPinPicker(nodeKey, title) {
				openModelPicker({
					title,
					onPick: (ref) => {
						handleOverride(nodeKey, "pin", ref);
					}
				});
			}
			async function handleApply(preset) {
				if (busy) {
					showToast("当前会话有任务进行中，请等结束后再应用团队。", "error");
					return;
				}
				setApplyingId(preset.id);
				try {
					const response = await applyPreset(sessionId, preset.id);
					if (response.ok) {
						showToast(`已启用团队「${preset.name}」；下一条任务会按该团队执行。`, "success");
						await refreshState();
					} else showToast(response.error || "应用团队失败", "error");
				} finally {
					setApplyingId(null);
				}
			}
			async function handleDuplicate(preset) {
				setDuplicatingId(preset.id);
				try {
					const response = await duplicatePreset(preset.id);
					if (response.ok) {
						showToast(`已复制为「${response.preset?.name ?? "副本"}」`, "success");
						await refreshState();
					} else showToast(response.error || "复制失败", "error");
				} finally {
					setDuplicatingId(null);
				}
			}
			async function handleDelete(preset) {
				const message = active?.presetId === preset.id ? `删除团队预设「${preset.name}」？当前已启用它的会话会保留启用的快照，直到你切换团队；删除后不能再从团队库重新应用。` : `删除团队预设「${preset.name}」？此操作不可恢复。`;
				if (!window.confirm(message)) return;
				const response = await deletePreset(preset.id);
				if (response.ok) {
					showToast("团队预设已删除", "success");
					await refreshState();
				} else showToast(response.error || "删除失败", "error");
			}
			async function finishSavedPreset(saved) {
				setEditor((current) => {
					if (!current) return current;
					return {
						...current,
						baseline: clone(saved),
						draft: clone(saved),
						isNew: false,
						dirty: false,
						focusName: false
					};
				});
				showToast("团队预设已保存", "success");
				const hadActive = dataRef.current?.active?.presetId === saved.id;
				const response = await refreshState();
				if (hadActive && response?.active?.presetId === saved.id) setReapplyInfo({
					presetId: saved.id,
					name: saved.name
				});
			}
			async function finishSavedSessionTeam(binding) {
				const saved = sessionPresetFromBinding(binding);
				setEditor((current) => {
					if (!current) return current;
					return {
						...current,
						baseline: clone(saved),
						draft: clone(saved),
						isNew: false,
						dirty: false,
						focusName: false,
						sessionUpdatedAt: binding?.updatedAt
					};
				});
				showToast("会话团队已保存（仅本会话生效，不改全局预设）", "success");
				await refreshState();
			}
			async function performSave(draft, promptConfirmed) {
				const current = editorRef.current;
				if (!current) return;
				const response = current.scope === "session" ? await saveSessionTeam({
					sessionId,
					previous: current.baseline,
					draft,
					promptConfirmed,
					expectedUpdatedAt: current.sessionUpdatedAt
				}) : await saveDraft({
					sessionId,
					previous: current.baseline,
					draft,
					promptConfirmed
				});
				if (response.ok && response.needsPromptSync) {
					setPromptSync({
						proposedPrompt: response.proposedPrompt,
						promptMode: response.promptMode,
						changes: Array.isArray(response.changes) ? response.changes : [],
						mode: response.mode === "llm" ? "llm" : "generated"
					});
					return;
				}
				if (response.ok) {
					if (current.scope === "session") await finishSavedSessionTeam(response.active);
					else if (response.preset) await finishSavedPreset(response.preset);
					return;
				}
				if (response.code === "STALE_SESSION_TEAM") {
					showToast(response.error || "会话团队在编辑期间发生了变化，请返回首页刷新后重试。", "error");
					await refreshState();
					return;
				}
				if (response.code === "PROMPT_SYNC_UNSAFE" || response.code === "PROMPT_SYNC_FAILED") {
					setPromptFailure({
						error: response.error || "提示词未能自动同步",
						changes: Array.isArray(response.changes) ? response.changes : []
					});
					return;
				}
				showToast(response.error || "保存失败", "error");
			}
			async function handleSaveClick() {
				const current = editorRef.current;
				if (!current || saving) return;
				if (!current.draft.name.trim()) {
					showToast("请先给团队起个名字。", "error");
					return;
				}
				setSaving(true);
				try {
					await performSave(current.draft, false);
				} finally {
					setSaving(false);
				}
			}
			async function handleAcceptPromptSync() {
				const current = editorRef.current;
				const proposal = promptSync;
				if (!current || !proposal) return;
				setPromptSync(null);
				setSaving(true);
				const updated = {
					...current.draft,
					prompt: proposal.proposedPrompt,
					promptMode: proposal.promptMode
				};
				setEditor((prev) => prev ? {
					...prev,
					draft: updated,
					dirty: true
				} : prev);
				try {
					await performSave(updated, true);
				} finally {
					setSaving(false);
				}
			}
			async function handleRegenerateAndSave() {
				const current = editorRef.current;
				if (!current || saving) return;
				setPromptFailure(null);
				setSaving(true);
				try {
					const generated = await generatePrompt(current.draft, sessionId);
					if (!generated.ok) {
						showToast(generated.error || "重新生成提示词失败，请先补全缺失字段。", "error");
						setEditor((prev) => prev ? {
							...prev,
							tab: "map"
						} : prev);
						return;
					}
					const updated = {
						...current.draft,
						prompt: generated.prompt,
						promptMode: "auto"
					};
					setEditor((prev) => prev ? {
						...prev,
						draft: updated,
						dirty: true
					} : prev);
					await performSave(updated, false);
				} finally {
					setSaving(false);
				}
			}
			async function handleResetPrompt() {
				const current = editorRef.current;
				if (!current || saving) return;
				if (!window.confirm("按当前编排重新生成提示词？这会在保存后覆盖你手改的提示词。")) return;
				const generated = await generatePrompt(current.draft, sessionId);
				if (!generated.ok) {
					showToast(generated.error || "重新生成失败：请先补全团队名称、分组和成员。", "error");
					return;
				}
				setEditor((prev) => prev ? {
					...prev,
					draft: {
						...prev.draft,
						prompt: generated.prompt,
						promptMode: "auto"
					},
					dirty: true
				} : prev);
				showToast("已按当前编排重新生成提示词；保存后生效。", "success");
			}
			async function handleReapply() {
				const info = reapplyInfo;
				if (!info) return;
				setReapplyInfo(null);
				if (busy) {
					showToast("当前会话有任务进行中，稍后可在团队库中对该预设点击“重新应用”。", "error");
					return;
				}
				const response = await applyPreset(sessionId, info.presetId);
				if (response.ok) {
					showToast(`已把「${info.name}」的最新版本重新应用到当前会话。`, "success");
					await refreshState();
				} else showToast(response.error || "重新应用失败", "error");
			}
			async function handleToggleAutoFollow(next) {
				if (settingBusy) return;
				setAutoFollowPending(next);
				setSettingBusy(true);
				try {
					const response = await setTeamSettings({
						sessionId,
						autoFollowSessionTeam: next
					});
					if (response.ok) {
						showToast(next ? "已开启：会话内新建的 continuable 子代理会自动加入会话团队并同步提示词。" : "已关闭：新增成员会以提示条提醒，由你确认后再同步。", "success");
						await refreshState();
					} else {
						setAutoFollowPending(null);
						showToast(response.error || "切换开关失败", "error");
					}
				} finally {
					setSettingBusy(false);
				}
			}
			async function handleOpenSessionSync() {
				try {
					const response = await previewSessionTeamSync(sessionId, false);
					if (response.ok) {
						setSyncPreview({
							...response,
							error: void 0,
							canRegenerate: false
						});
						return;
					}
					if (response.code === "PROMPT_SYNC_UNSAFE" || response.code === "PROMPT_SYNC_FAILED") {
						setSyncPreview({
							pending: [],
							members: [],
							changes: Array.isArray(response.changes) ? response.changes : [],
							proposedPrompt: "",
							promptMode: "manual",
							mode: "llm",
							promptChanged: false,
							promptPending: true,
							updatedAt: 0,
							error: response.error || "提示词未能自动同步",
							canRegenerate: true
						});
						return;
					}
					showToast(response.error || "读取会话团队变化失败", "error");
					await refreshState();
				} catch (error) {
					showToast(error instanceof Error ? error.message : String(error), "error");
				}
			}
			async function handleRegenerateSessionSync() {
				if (syncRegenerating) return;
				setSyncRegenerating(true);
				try {
					const response = await previewSessionTeamSync(sessionId, true);
					if (response.ok) setSyncPreview({
						...response,
						error: void 0,
						canRegenerate: false
					});
					else showToast(response.error || "重新生成提示词失败", "error");
				} finally {
					setSyncRegenerating(false);
				}
			}
			async function handleConfirmSessionSync() {
				const preview = syncPreview;
				if (!preview || preview.error || saving) return;
				setSaving(true);
				try {
					const response = await confirmSessionTeamSync({
						sessionId,
						pending: preview.pending.map((row) => row.dispatchName),
						prompt: preview.proposedPrompt,
						promptMode: preview.promptMode,
						expectedUpdatedAt: preview.updatedAt
					});
					if (response.ok) {
						setSyncPreview(null);
						showToast("已同步到当前会话团队（不改全局预设）", "success");
						await refreshState();
						return;
					}
					if (response.code === "STALE_SESSION_TEAM") {
						setSyncPreview(null);
						showToast(response.error || "会话团队已发生变化，请重新查看差异。", "error");
						await refreshState();
						return;
					}
					setSyncPreview({
						...preview,
						error: response.error || "同步失败",
						canRegenerate: true
					});
				} finally {
					setSaving(false);
				}
			}
			function handleFreezeClick() {
				const currentActive = dataRef.current?.active;
				if (!currentActive) return;
				const preset = (dataRef.current?.presets ?? []).find((candidate) => candidate.id === currentActive.presetId) ?? null;
				if (!preset) {
					setFreezeDialog({
						kind: "conflict",
						presetId: currentActive.presetId,
						presetName: currentActive.name,
						currentRevision: null,
						sessionRevision: currentActive.revision ?? null,
						error: "当前会话绑定的全局预设已被删除，只能另存为新预设。"
					});
					return;
				}
				if (Number(preset.revision) !== Number(currentActive.revision)) {
					setFreezeDialog({
						kind: "conflict",
						presetId: preset.id,
						presetName: preset.name,
						currentRevision: preset.revision,
						sessionRevision: currentActive.revision ?? null
					});
					return;
				}
				setFreezeDialog({
					kind: "confirm",
					presetId: preset.id,
					presetName: preset.name,
					currentRevision: preset.revision,
					sessionRevision: currentActive.revision ?? null
				});
			}
			async function submitFreeze(force) {
				const dialog = freezeDialog;
				if (!dialog || freezeBusy) return;
				if (dialog.kind === "conflict" && dialog.currentRevision === null) {
					openSaveAsDialog();
					return;
				}
				setFreezeBusy(true);
				try {
					const response = await freezeSessionTeam({
						sessionId,
						expectedPresetRevision: dialog.currentRevision ?? void 0,
						force
					});
					if (response.ok) {
						setFreezeDialog(null);
						showToast(`已把会话团队固化回预设「${response.preset?.name ?? dialog.presetName}」（rev ${response.preset?.revision ?? "?"}）`, "success");
						await refreshState();
						return;
					}
					if (response.code === "PRESET_CHANGED" || response.code === "PRESET_CONFLICT") {
						setFreezeDialog({
							kind: "conflict",
							presetId: dialog.presetId,
							presetName: response.currentName ?? dialog.presetName,
							currentRevision: response.currentRevision ?? dialog.currentRevision,
							sessionRevision: response.sessionRevision ?? dialog.sessionRevision
						});
						return;
					}
					if (response.code === "PRESET_DELETED") {
						setFreezeDialog({
							kind: "conflict",
							presetId: dialog.presetId,
							presetName: dialog.presetName,
							currentRevision: null,
							sessionRevision: dialog.sessionRevision,
							error: response.error
						});
						return;
					}
					setFreezeDialog((current) => current ? {
						...current,
						error: response.error || "固化失败"
					} : current);
				} finally {
					setFreezeBusy(false);
				}
			}
			function openSaveAsDialog() {
				const currentActive = dataRef.current?.active;
				if (!currentActive) return;
				setFreezeDialog(null);
				setSaveAsDialog({
					name: `${currentActive.name}（会话版）`,
					busy: false,
					error: ""
				});
			}
			async function submitSaveAs() {
				const dialog = saveAsDialog;
				if (!dialog || dialog.busy) return;
				const name = dialog.name.trim();
				if (!name) {
					setSaveAsDialog({
						...dialog,
						error: "请输入新预设名称。"
					});
					return;
				}
				setSaveAsDialog({
					...dialog,
					busy: true,
					error: ""
				});
				try {
					const response = await saveSessionTeamAs({
						sessionId,
						name
					});
					if (response.ok) {
						setSaveAsDialog(null);
						showToast(`已另存为新预设「${response.preset?.name ?? name}」，当前会话已切换到它`, "success");
						await refreshState();
						return;
					}
					setSaveAsDialog((current) => current ? {
						...current,
						busy: false,
						error: response.error || "另存失败"
					} : current);
				} catch (error) {
					setSaveAsDialog((current) => current ? {
						...current,
						busy: false,
						error: error instanceof Error ? error.message : String(error)
					} : current);
				}
			}
			function backHome() {
				if (editor?.dirty && !window.confirm("有未保存的修改，确定返回团队库吗？")) return;
				setEditor(null);
				setPromptSync(null);
				setPromptFailure(null);
				setReapplyInfo(null);
			}
			const sessionScope = editor?.scope === "session";
			const samePresetActive = Boolean(!sessionScope && active && editor && active.presetId === editor.baseline.id);
			const activeMatchesEditor = Boolean(sessionScope ? active && editor && active.presetId === editor.baseline.id : samePresetActive && editor && active.revision === editor.baseline.revision);
			const activeRuntime = activeMatchesEditor ? runtime : null;
			if (loading) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dto-root",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: CSS }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-toolbar",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-toolbar-title",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(BrandMark, {}), "团队编排"]
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-loading",
						children: "正在读取团队库和模型列表…"
					})
				]
			});
			if (!data) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dto-root",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: CSS }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-toolbar",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-toolbar-title",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(BrandMark, {}), "团队编排"]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dto-toolbar-actions",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dto-btn dto-btn-sm",
								onClick: () => {
									setLoading(true);
									refreshState().finally(() => setLoading(false));
								},
								children: "重试"
							})
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-error",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { children: loadError || "读取团队数据失败" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dto-hint",
							children: "插件路由可能尚未就绪，请稍后重试。"
						})]
					})
				]
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dto-root",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: CSS }),
					editor ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-editor",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dto-toolbar",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn dto-btn-ghost dto-btn-sm",
										onClick: backHome,
										children: sessionScope ? "← 当前团队" : "← 团队库"
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-toolbar-title",
										style: { fontSize: 13.5 },
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(BrandMark, {}), editor.isNew ? "新建团队" : sessionScope ? "编辑会话团队" : "编辑团队"]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-toolbar-actions",
										children: [
											editor.dirty ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dto-badge dto-badge-warn",
												children: "未保存"
											}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dto-badge dto-badge-success",
												children: "已保存"
											}),
											sessionScope ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dto-badge dto-badge-primary",
												children: "仅当前会话"
											}) : activeMatchesEditor ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dto-badge dto-badge-primary",
												children: "当前会话使用中"
											}) : null,
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dto-btn dto-btn-primary dto-btn-sm",
												disabled: !editor.dirty || saving,
												onClick: () => {
													handleSaveClick();
												},
												children: saving ? "处理中…" : "保存"
											})
										]
									})
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dto-editor-head",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-editor-row",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											className: "dto-input dto-name-input",
											placeholder: "团队名称（保存必填）",
											value: editor.draft.name,
											autoFocus: Boolean(editor.focusName),
											onChange: (event) => mutateDraft((draft) => {
												draft.name = event.target.value;
											})
										})
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										className: "dto-input dto-desc-input",
										placeholder: "团队定位 / 适用场景（可选，用于首页展示与提示词开头）",
										value: editor.draft.description,
										onChange: (event) => mutateDraft((draft) => {
											draft.description = event.target.value;
										})
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-tabs",
										role: "tablist",
										"aria-label": "团队编辑视图",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											role: "tab",
											"aria-selected": editor.tab === "map",
											className: `dto-tab${editor.tab === "map" ? " dto-tab-active" : ""}`,
											onClick: () => setTab("map"),
											children: "脑图编排"
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											role: "tab",
											"aria-selected": editor.tab === "prompt",
											className: `dto-tab${editor.tab === "prompt" ? " dto-tab-active" : ""}`,
											onClick: () => setTab("prompt"),
											children: "团队提示词"
										})]
									}),
									editor.origin === "model-edit" && editor.dirty ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-notice",
										children: "这是模型按 /team-edit 生成的修改草稿，尚未保存。请核对后点击「保存」；未保存前预设库不会被改动。"
									}) : null,
									sessionScope ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-notice",
										children: [
											"正在编辑当前会话的团队编组：保存只写入本会话，不会改动全局预设「",
											active?.name ?? editor.draft.name,
											"」。会话内新增/修改的成员可以在这里继续编辑；返回首页后可将最新编组「固化回预设」或「另存为新预设」。"
										]
									}) : null,
									samePresetActive && !activeMatchesEditor ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-notice dto-notice-warn",
										children: [
											"当前会话正在使用这个预设的旧快照（rev ",
											active?.revision,
											"）。这里的修改尚未应用；保存后系统会询问是否重新应用到当前会话。"
										]
									}) : null,
									!sessionScope && !samePresetActive && active ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-notice",
										children: [
											"当前会话生效团队：",
											active.name,
											"（rev ",
											active.revision,
											"）。编辑或保存这个预设不会自动切换当前会话的团队；需要时可在团队库点击“重新应用”。"
										]
									}) : null,
									busy && !sessionScope ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-notice dto-notice-warn",
										children: "当前会话有任务进行中：可以继续编辑并保存预设，但要等任务结束后才能重新应用或切换团队。"
									}) : null
								]
							}),
							editor.tab === "map" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dto-editor-body",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MindMap, {
									draft: editor.draft,
									selected: editor.selected,
									runtime: activeRuntime,
									modelLabel,
									onSelect: setSelected,
									onAddGroup: addGroup,
									onAddMember: addMember,
									onMemberDrop,
									onGroupDrop,
									onMemberToGroup
								})
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dto-editor-body",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-prompt-panel",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-prompt-head",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: `dto-badge${editor.draft.promptMode === "auto" ? " dto-badge-primary" : ""}`,
													children: editor.draft.promptMode === "auto" ? "自动生成" : "手动编辑"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dto-hint",
													children: "保存时若配置有改动，会先读取当前提示词与本次差异，只改相关处并展示差异预览；不会直接覆盖你的手写内容。"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dto-btn dto-btn-sm",
													onClick: () => {
														handleResetPrompt();
													},
													children: "重置为自动生成"
												})
											]
										}),
										editor.dirty ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice",
											children: "有未保存的改动。若改过节点/职责，保存时会弹出提示词同步预览；只改模型链或手改提示词则不需要同步。"
										}) : null,
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
											className: "dto-prompt-area",
											value: editor.draft.prompt,
											spellCheck: false,
											onChange: (event) => mutateDraft((draft) => {
												draft.prompt = event.target.value;
												draft.promptMode = "manual";
											}),
											"aria-label": "团队提示词"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-hint",
											children: "提示词不包含成员模型名或优先级。它会在使用预设后、下一次请求时作为运行上下文快照追加到主会话（不改动系统提示词；旧快照留在历史中，以最新为准）；本面板始终展示当前版本。"
										})
									]
								})
							}),
							editor.selected ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Inspector, {
								draft: editor.draft,
								selected: editor.selected,
								runtime: activeRuntime,
								rootModel,
								modelLabel,
								mutateDraft,
								openModelPicker,
								onOverride: (nodeKey, action, model) => {
									handleOverride(nodeKey, action, model);
								},
								onClose: () => setSelected(null)
							}) : null
						]
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dto-toolbar",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-toolbar-title",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(BrandMark, {}), "团队编排"]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dto-toolbar-actions",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dto-btn dto-btn-sm",
								onClick: () => {
									refreshState();
									loadModels(false);
								},
								children: "刷新"
							})
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-content",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-home",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-hero",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: "把团队职责画成脑图" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: "每个节点是一名成员角色；分组只用于职责归类，所有成员都由当前会话主控直接分派。预设全局共享，可在这里调整模型优先级与团队提示词。" })]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-auto-follow",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dto-switch",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											type: "checkbox",
											checked: autoFollow,
											disabled: settingBusy,
											onChange: (event) => {
												handleToggleAutoFollow(event.target.checked);
											}
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "会话内自动显示会话实时编组" })]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "dto-hint",
										children: autoFollow ? "开启中：会话里新建的 continuable 子代理会自动加入会话团队并同步团队提示词（仅本会话，不改全局预设）。" : "关闭中：会话里新建 continuable 子代理时只显示提示条；点击并确认差异后才写入会话团队与提示词。"
									})]
								}),
								active ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-section-head",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: "当前会话生效团队" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dto-hint",
											children: "仅当前会话"
										})]
									}),
									sessionTeam && (sessionTeam.pending.length > 0 || sessionTeam.promptPending) ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-session-sync-bar",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [sessionTeam.promptPending ? sessionTeam.promptSyncing ? "团队提示词正在后台同步…" : `团队提示词待同步${sessionTeam.promptPendingError ? `：${sessionTeam.promptPendingError}` : ""}` : `检测到会话编组变化：新增 ${sessionTeam.pending.map((row) => row.name).join("、")}（${sessionTeam.pending.length} 名）${sessionTeam.pending.some((row) => row.confirmOnly) ? "（来自切换预设前的会话，需确认后加入）" : ""}`, sessionTeam.pending.length > 0 && sessionTeam.promptPending ? `；另有 ${sessionTeam.pending.length} 名新成员待确认` : ""] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn dto-btn-sm",
											onClick: () => {
												handleOpenSessionSync();
											},
											children: "查看并同步"
										})]
									}) : null,
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-live-card",
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-live-head",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-badge dto-badge-success",
														children: "生效中"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-live-title",
														children: active.name
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														className: "dto-badge",
														children: ["rev ", active.revision]
													}),
													sessionTeam?.dirty ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-badge dto-badge-warn",
														children: "未固化到预设"
													}) : null,
													activePreset && activePreset.revision !== active.revision ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-badge",
														title: `全局预设已是 rev ${activePreset.revision}，当前会话快照为 rev ${active.revision}`,
														children: "会话基于旧快照"
													}) : null,
													busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-badge dto-badge-warn",
														children: "任务进行中"
													}) : null,
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "dto-spacer" }),
													activePreset ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-sm",
														onClick: () => {
															openPresetById(active.presetId);
														},
														children: "编辑预设"
													}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-hint",
														children: "预设已从团队库删除，当前仅保留快照"
													})
												]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "dto-live-body",
												children: runtime ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "dto-live-row",
														children: [
															statusDot(runtime.root?.status),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "dto-live-name",
																children: "主控（当前会话）"
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "dto-badge",
																children: statusText(runtime.root?.status) || "主控"
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
																className: "dto-live-model",
																title: modelLabel(runtime.root?.currentModel),
																children: ["模型：", modelLabel(runtime.root?.currentModel)]
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
																className: "dto-live-actions",
																children: [runtime.root?.canRestore ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	className: "dto-btn dto-btn-sm",
																	onClick: () => {
																		handleOverride("root", "restore");
																	},
																	children: "恢复首选"
																}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	className: "dto-btn dto-btn-sm",
																	onClick: () => openPinPicker("root", "固定主控模型"),
																	children: runtime.root?.pinnedModel ? "更换固定" : "固定模型"
																})]
															})
														]
													}),
													(active.members ?? []).map((member) => {
														const node = runtime.members?.[member.id];
														const state = memberState(node);
														return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															className: "dto-live-row",
															children: [
																statusDot(node?.status),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dto-live-name",
																	children: member.name
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dto-badge",
																	children: statusText(node?.status) || "—"
																}),
																state?.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dto-badge dto-badge-success",
																	children: "运行中"
																}) : null,
																state && !state.created ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dto-badge",
																	children: "未创建"
																}) : null,
																state && state.created && !state.live ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dto-badge",
																	children: "已创建·空闲"
																}) : null,
																state && state.created && state.live && !state.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dto-badge",
																	children: "已创建·待命"
																}) : null,
																/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
																	className: "dto-live-model",
																	title: modelLabel(node?.currentModel),
																	children: ["模型：", modelLabel(node?.currentModel)]
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
																	className: "dto-live-actions",
																	children: [node?.canRestore ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																		type: "button",
																		className: "dto-btn dto-btn-sm",
																		onClick: () => {
																			handleOverride(member.id, "restore");
																		},
																		children: "恢复首选"
																	}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																		type: "button",
																		className: "dto-btn dto-btn-sm",
																		onClick: () => openPinPicker(member.id, `固定「${member.name}」的模型`),
																		children: node?.pinnedModel ? "更换固定" : "固定模型"
																	})]
																})
															]
														}, member.id);
													}),
													runtime.lastError ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
														className: "dto-notice dto-notice-error",
														style: { marginTop: 6 },
														children: runtime.lastError
													}) : null
												] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													className: "dto-hint",
													children: "尚未收到这个会话的实时路由状态；如果任务正在运行，请稍后刷新。"
												})
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-live-footer",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-sm",
														onClick: () => {
															openSessionEditor();
														},
														children: "编辑会话团队"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-sm",
														disabled: Boolean(sessionTeam?.promptPending),
														title: sessionTeam?.promptPending ? "团队提示词待同步，请先点提示条处理" : "把当前会话团队写回绑定的全局预设",
														onClick: handleFreezeClick,
														children: "固化回预设"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-sm",
														disabled: Boolean(sessionTeam?.promptPending),
														title: sessionTeam?.promptPending ? "团队提示词待同步，请先点提示条处理" : "用当前会话团队另存为新预设",
														onClick: openSaveAsDialog,
														children: "另存为新预设"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dto-hint",
														children: "会话内新增/修改只影响本会话；固化或另存才会写入团队库。"
													})
												]
											})
										]
									}),
									runtime ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-hint",
										style: { marginTop: 6 },
										children: "“固定模型”只影响当前会话，不改预设；会暂停该节点的自动兜底，直到手动恢复或换团队。"
									}) : null
								] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-notice",
									children: [
										"当前会话还没有启用团队。你可以在对话里说“使用【团队名称】团队”，或使用 ",
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", { children: "/team-use 团队名称" }),
										"；要让主控按预设团队执行任务，先在下方团队库里点击“应用”。"
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-section-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: "团队库" }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: "dto-hint",
										children: [
											"全局可用 · 共 ",
											presets.length,
											" 个"
										]
									})]
								}), presets.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-empty",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: "还没有保存的团队预设" }),
										"在对话里说“我要编排团队”并描述需求，或使用 ",
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", { children: "/team-new 你的编排需求" }),
										"。助手会先与你确认方案，再在右侧打开脑图面板；调整后在这里保存。"
									]
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dto-grid",
									children: presets.map((preset) => {
										const isActivePreset = active?.presetId === preset.id;
										const hasNewerRevision = isActivePreset && active?.revision !== preset.revision;
										const ownChains = preset.members.filter((member) => member.models.length > 0).length;
										return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: `dto-card${isActivePreset ? " dto-card-active" : ""}`,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-card-main",
												role: "button",
												tabIndex: 0,
												onClick: () => openEditor(preset, false),
												onKeyDown: (event) => {
													if (event.key === "Enter" || event.key === " ") openEditor(preset, false);
												},
												title: "打开编辑",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "dto-editor-row",
														children: [
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "dto-card-name",
																children: preset.name
															}),
															isActivePreset ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "dto-badge dto-badge-primary",
																children: "当前生效"
															}) : null,
															hasNewerRevision ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "dto-badge dto-badge-warn",
																children: "有更新"
															}) : null
														]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
														className: "dto-card-desc",
														children: preset.description || "（未填写团队定位）"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "dto-card-meta",
														children: [
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [preset.members.length, " 名成员"] }),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "·" }),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [preset.groups.length, " 个分组"] }),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "·" }),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [ownChains, " 个独立模型策略"] }),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "·" }),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [preset.rootFallback.length, " 个主控兜底"] })
														]
													})
												]
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-card-actions",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-sm",
														disabled: busy || applyingId === preset.id,
														onClick: () => {
															handleApply(preset);
														},
														title: busy ? "当前会话有任务进行中，暂时不能切换团队" : "绑定当前会话并注入团队提示词",
														children: applyingId === preset.id ? "应用中…" : isActivePreset ? "重新应用" : "应用"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-ghost dto-btn-sm",
														onClick: () => openEditor(preset, false, true),
														title: "在编辑页修改团队名称",
														children: "重命名"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-ghost dto-btn-sm",
														disabled: duplicatingId === preset.id,
														onClick: () => {
															handleDuplicate(preset);
														},
														children: duplicatingId === preset.id ? "复制中…" : "复制"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dto-btn dto-btn-ghost dto-btn-sm dto-btn-danger",
														onClick: () => {
															handleDelete(preset);
														},
														children: "删除"
													})
												]
											})]
										}, preset.id);
									})
								})] }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dto-hint",
									children: "新建或大幅调整可以在对话里让助手重新编排；保存后的预设都在这里全局可见。提示词编辑、模型优先级和兜底状态以右侧面板为准。"
								})
							]
						})
					})] }),
					syncPreview ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-modal-backdrop",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal dto-modal-wide",
							role: "dialog",
							"aria-modal": "true",
							"aria-label": "同步会话团队变化",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-modal-title",
										children: syncPreview.error ? "提示词同步失败" : "同步会话团队变化"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "dto-badge",
										children: syncPreview.mode === "llm" ? "读取现有提示词后增量修改" : syncPreview.mode === "generated" ? "按新编组自动生成" : "仅更新会话编组"
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-body",
									children: [
										syncPreview.error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice dto-notice-error",
											style: { marginBottom: 10 },
											children: syncPreview.error
										}) : null,
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-hint",
											style: { marginBottom: 10 },
											children: syncPreview.error ? "现有手写提示词没有被改动。可以按新编组重新生成一份提示词并同步，或取消后稍后再试。" : "以下变化只写入当前会话的团队编组与提示词，不会改动全局预设。确认后才生效。"
										}),
										syncPreview.members.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											style: { marginBottom: 10 },
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dto-hint",
												style: { marginBottom: 4 },
												children: [
													"将加入会话团队的成员（",
													syncPreview.members.length,
													"）："
												]
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
												className: "dto-change-list",
												children: syncPreview.members.map((member) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [
													member.name,
													"（",
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", { children: member.dispatchName }),
													"）",
													member.role ? ` — ${member.role}` : ""
												] }, member.id))
											})]
										}) : null,
										syncPreview.changes.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
											className: "dto-change-list",
											children: syncPreview.changes.map((change, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: changeSummary(change) }, index))
										}) : null,
										!syncPreview.error && (syncPreview.promptChanged || syncPreview.mode !== "none") ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-diff-box",
											"aria-label": "提示词差异",
											children: lineDiff(syncPreview.basePrompt ?? "", syncPreview.proposedPrompt).map((line, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: `dto-diff-line dto-diff-${line.type}`,
												children: [line.type === "add" ? "+ " : line.type === "del" ? "− " : "  ", line.text]
											}, index))
										}) : null
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-foot",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dto-hint",
											children: "只影响当前会话。"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn",
											onClick: () => setSyncPreview(null),
											disabled: saving,
											children: "取消"
										}),
										syncPreview.error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn dto-btn-primary",
											disabled: saving || syncRegenerating,
											onClick: () => {
												handleRegenerateSessionSync();
											},
											children: syncRegenerating ? "处理中…" : "按新编组重新生成并同步"
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn dto-btn-primary",
											disabled: saving,
											onClick: () => {
												handleConfirmSessionSync();
											},
											children: saving ? "同步中…" : "确认同步"
										})
									]
								})
							]
						})
					}) : null,
					freezeDialog ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-modal-backdrop",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal",
							role: "dialog",
							"aria-modal": "true",
							"aria-label": freezeDialog.kind === "conflict" ? "固化冲突" : "固化回预设",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-modal-title",
										children: freezeDialog.kind === "conflict" ? "全局预设已更新" : "固化回预设？"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										onClick: () => {
											if (!freezeBusy) setFreezeDialog(null);
										},
										"aria-label": "关闭",
										children: "✕"
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-body",
									children: [
										freezeDialog.error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice dto-notice-error",
											style: { marginBottom: 10 },
											children: freezeDialog.error
										}) : null,
										freezeDialog.kind === "conflict" ? freezeDialog.currentRevision === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-hint",
											children: freezeDialog.error || "当前会话绑定的全局预设已被删除，只能另存为新预设。"
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-hint",
											children: [
												"当前会话基于 rev ",
												freezeDialog.sessionRevision,
												" 的团队快照，而全局预设「",
												freezeDialog.presetName,
												"」已是 rev ",
												freezeDialog.currentRevision,
												"。 继续固化会用当前会话团队整体覆盖全局预设并生成 rev ",
												freezeDialog.currentRevision + 1,
												"；也可以改为另存为新预设。"
											]
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-hint",
											children: [
												"将把当前会话团队（",
												active?.members?.length ?? 0,
												" 名成员）整套写回全局预设「",
												freezeDialog.presetName,
												"」并生成 rev ",
												(freezeDialog.currentRevision ?? 0) + 1,
												"。 名称、描述、分组、成员、模型链、主控兜底与提示词都会以会话版本为准。"
											]
										}),
										sessionTeam?.pending?.length ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-notice dto-notice-warn",
											style: { marginTop: 10 },
											children: [
												"还有 ",
												sessionTeam.pending.length,
												" 名待确认成员未纳入会话团队，不会写入本次固化。"
											]
										}) : null
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dto-modal-foot",
									children: freezeDialog.kind === "conflict" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn",
										disabled: freezeBusy,
										onClick: openSaveAsDialog,
										children: "另存为新预设"
									}), freezeDialog.currentRevision !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn dto-btn-primary",
										disabled: freezeBusy,
										onClick: () => {
											submitFreeze(true);
										},
										children: freezeBusy ? "处理中…" : "用会话版本覆盖"
									}) : null] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn",
										disabled: freezeBusy,
										onClick: () => setFreezeDialog(null),
										children: "取消"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn dto-btn-primary",
										disabled: freezeBusy,
										onClick: () => {
											submitFreeze(false);
										},
										children: freezeBusy ? "处理中…" : "确认固化"
									})] })
								})
							]
						})
					}) : null,
					saveAsDialog ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-modal-backdrop",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal",
							role: "dialog",
							"aria-modal": "true",
							"aria-label": "另存为新预设",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-modal-title",
										children: "另存为新预设"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										onClick: () => {
											if (!saveAsDialog.busy) setSaveAsDialog(null);
										},
										"aria-label": "关闭",
										children: "✕"
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-body",
									children: [
										saveAsDialog.error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice dto-notice-error",
											style: { marginBottom: 10 },
											children: saveAsDialog.error
										}) : null,
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-hint",
											style: { marginBottom: 8 },
											children: [
												"用当前会话团队（",
												active?.members?.length ?? 0,
												" 名成员；含会话内新增/修改）创建一个新的全局预设，原预设不变。创建后当前会话会切换到新预设。"
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											className: "dto-input",
											placeholder: "新预设名称",
											value: saveAsDialog.name,
											autoFocus: true,
											onChange: (event) => setSaveAsDialog({
												...saveAsDialog,
												name: event.target.value,
												error: ""
											})
										}),
										sessionTeam?.pending?.length ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dto-notice dto-notice-warn",
											style: { marginTop: 10 },
											children: [
												"还有 ",
												sessionTeam.pending.length,
												" 名待确认成员未纳入会话团队，不会写入新预设。"
											]
										}) : null
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-foot",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn",
										disabled: saveAsDialog.busy,
										onClick: () => setSaveAsDialog(null),
										children: "取消"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn dto-btn-primary",
										disabled: saveAsDialog.busy,
										onClick: () => {
											submitSaveAs();
										},
										children: saveAsDialog.busy ? "处理中…" : "另存并切换"
									})]
								})
							]
						})
					}) : null,
					promptSync && editor ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PromptDiffModal, {
						state: promptSync,
						before: editor.draft.prompt,
						saving,
						onCancel: () => setPromptSync(null),
						onAccept: () => {
							handleAcceptPromptSync();
						}
					}) : null,
					promptFailure ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-modal-backdrop",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal",
							role: "dialog",
							"aria-modal": "true",
							"aria-label": "提示词同步失败",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-modal-title",
										children: "提示词未能自动同步"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										onClick: () => setPromptFailure(null),
										"aria-label": "关闭",
										children: "✕"
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-body",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-notice dto-notice-error",
											style: { marginBottom: 10 },
											children: promptFailure.error
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dto-hint",
											children: "现有手写内容没有被改动，预设也还没有保存。你可以先去“团队提示词”里手动修改，再重新保存；或按当前节点编排重新生成一份提示词。"
										}),
										promptFailure.changes.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
											className: "dto-change-list",
											style: { marginTop: 10 },
											children: promptFailure.changes.map((change, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: changeSummary(change) }, index))
										}) : null
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-foot",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn",
											onClick: () => setPromptFailure(null),
											children: "取消"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn",
											onClick: () => {
												setPromptFailure(null);
												setEditor((current) => current ? {
													...current,
													tab: "prompt"
												} : current);
											},
											children: "手动编辑"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dto-btn dto-btn-primary",
											disabled: saving,
											onClick: () => {
												handleRegenerateAndSave();
											},
											children: saving ? "处理中…" : "按新编排重新生成并保存"
										})
									]
								})
							]
						})
					}) : null,
					reapplyInfo ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dto-modal-backdrop",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dto-modal",
							role: "dialog",
							"aria-modal": "true",
							"aria-label": "重新应用预设",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-modal-title",
										children: "重新应用到当前会话？"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-icon-btn",
										onClick: () => setReapplyInfo(null),
										"aria-label": "关闭",
										children: "✕"
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-body",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dto-hint",
										children: [
											"已保存团队「",
											reapplyInfo.name,
											"」。当前会话正在使用这个预设的旧快照；重新应用会在下一次请求时追加新的团队提示词运行上下文（不改动系统提示词），并更新成员/根节点的模型策略。尚未开始的任务和新委派会使用新版本。"
										]
									}), busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dto-notice dto-notice-warn",
										style: { marginTop: 10 },
										children: "当前会话有任务进行中，暂时不能重新应用。可以先“稍后”，等任务结束后在团队库点击该预设的“重新应用”。"
									}) : null]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dto-modal-foot",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn",
										onClick: () => setReapplyInfo(null),
										children: "稍后"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dto-btn dto-btn-primary",
										disabled: busy,
										onClick: () => {
											handleReapply();
										},
										children: "重新应用到当前会话"
									})]
								})
							]
						})
					}) : null,
					picker ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelPicker, {
						title: picker.title,
						groups: models,
						loading: modelsLoading,
						error: modelsError,
						exclude: picker.exclude,
						onPick: (ref, label) => {
							const request = picker;
							setPicker(null);
							request.onPick(ref, label);
						},
						onClose: () => setPicker(null)
					}) : null,
					toast ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: `dto-toast ${toast.kind}`,
						role: "status",
						children: toast.message
					}) : null
				]
			});
		}
		//#endregion
		//#region src/client/index.tsx
		const KIND = "teamOrchestrator";
		const TYPE_ID = "dsh-team-orchestrator/panel";
		function TeamIcon() {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: "16",
				height: "16",
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "1.7",
				strokeLinecap: "round",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "12",
						cy: "5",
						r: "2.4"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "6.2",
						cy: "18",
						r: "2.4"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "17.8",
						cy: "18",
						r: "2.4"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M12 7.6v4.2M12 11.8 7.4 15.8M12 11.8l4.6 4" })
				]
			});
		}
		function Body(props) {
			const sessionId = String(props.sessionId ?? "");
			useStore();
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(App, { sessionId });
		}
		function presetDetail(preset) {
			const description = String(preset?.description ?? "").replace(/\s+/g, " ").trim();
			const short = description.length > 72 ? `${description.slice(0, 71)}…` : description;
			const count = Number(preset?.memberCount);
			return [short, Number.isFinite(count) && count > 0 ? `${count} 名成员` : ""].filter(Boolean).join(" · ") || "（暂无说明）";
		}
		const inject = ["slots"];
		function apply(ctx) {
			ctx.inject(["sidebarRight", "sidebarRightTabs"], (scope) => {
				const tabs = scope.get("sidebarRightTabs");
				const nav = scope.get("sidebarRight");
				if (!tabs || !nav) return;
				scope.effect(() => tabs.register({
					id: TYPE_ID,
					kind: KIND,
					priority: "extension",
					keepMounted: true,
					title: () => "团队编排",
					guide: [{
						id: "team",
						order: 60,
						title: () => "团队编排",
						description: () => "团队预设、脑图职责、模型兜底与提示词",
						icon: TeamIcon
					}]
				}), "team-orchestrator: tab type");
				scope.effect(() => scope.slots.inject("sidebar.right.pane.tab", () => scope.slots.register({
					name: "sidebar.right.pane.tab",
					key: TYPE_ID
				}, Body)), "team-orchestrator: tab body");
				scope.effect(() => {
					let stopped = false;
					let inFlight = false;
					let timer = null;
					const seen = /* @__PURE__ */ new Set();
					const tick = async () => {
						if (stopped || inFlight) return;
						const raw = nav.mounted?.getSnapshot?.();
						const sessionId = raw === void 0 || raw === null ? "" : String(raw);
						if (!sessionId) return;
						inFlight = true;
						try {
							const data = await getInbox(sessionId);
							if (stopped || !data?.ok) return;
							setLive(sessionId, {
								runtime: data.runtime ?? null,
								session: data.session ?? null,
								...Object.prototype.hasOwnProperty.call(data, "active") ? { active: data.active ?? null } : {},
								...Object.prototype.hasOwnProperty.call(data, "sessionTeam") ? { sessionTeam: data.sessionTeam ?? null } : {}
							});
							for (const request of Array.isArray(data.requests) ? data.requests : []) {
								if (!request?.id || seen.has(request.id)) continue;
								const mounted = nav.mounted?.getSnapshot?.();
								if (mounted === void 0 || mounted === null || String(mounted) !== sessionId) break;
								setIntent(sessionId, request);
								try {
									nav.openTab(KIND, { params: { requestId: request.id } });
									seen.add(request.id);
									ackIntent(sessionId, request.id);
								} catch {
									clearIntent(sessionId, request.id);
									break;
								}
							}
						} catch {} finally {
							inFlight = false;
						}
					};
					const onVisible = () => {
						if (document.visibilityState === "visible") tick();
					};
					tick();
					timer = window.setInterval(() => {
						tick();
					}, 1e3);
					document.addEventListener("visibilitychange", onVisible);
					return () => {
						stopped = true;
						if (timer !== null) window.clearInterval(timer);
						document.removeEventListener("visibilitychange", onVisible);
					};
				}, "team-orchestrator: auto-open poller");
			});
			ctx.inject(["commandUi", "sessions"], (scope) => {
				const commandUi = scope.get("commandUi");
				const sessions = scope.get("sessions");
				if (!commandUi || typeof commandUi.decorate !== "function") return;
				if (!sessions || typeof sessions.binding !== "function") return;
				const makePicker = (name, labels) => ({
					name,
					available: () => true,
					ui: {
						kind: "popupSelect",
						searchLabels: () => labels,
						options: async (session, signal) => {
							const { presets, activePresetId } = await getPresetChoices(String(session?.sessionId ?? ""), signal);
							return presets.map((preset) => {
								const option = {
									id: preset.id,
									label: preset.name,
									detail: presetDetail(preset)
								};
								if (preset.id === activePresetId) option.badge = "使用中";
								return option;
							});
						},
						onSelect: async (option, session) => {
							const sessionId = String(session?.sessionId ?? "");
							const face = sessions.binding(sessionId);
							if (!face?.ctx) return;
							const sctx = face.ctx;
							const conversation = sctx.get?.("conversation");
							const presetName = String(option?.label ?? "").trim();
							if (!presetName) return;
							const line = `/${name} ${presetName} `;
							queueMicrotask(() => {
								try {
									conversation?.input?.for?.(sctx)?.setDraft?.(line);
								} catch {}
							});
						}
					}
				});
				for (const decoration of [makePicker("team-use", {
					placeholder: "搜索团队预设…",
					empty: "还没有团队预设。先用 /team-new 新建一个，保存后这里就会出现。",
					noResults: "没有匹配的团队预设"
				}), makePicker("team-edit", {
					placeholder: "搜索要修改的团队预设…",
					empty: "还没有团队预设。先用 /team-new 新建一个，保存后才能修改。",
					noResults: "没有匹配的团队预设"
				})]) scope.effect(() => commandUi.decorate(decoration), `team-orchestrator: /${decoration.name} preset picker`);
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
