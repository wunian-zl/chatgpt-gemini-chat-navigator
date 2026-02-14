/**
 * AI 聊天导航 - V17
 *
 * 更新内容：
 * 1. 支持 Gemini 与 ChatGPT。
 * 2. 持久索引，避免虚拟列表回收导致目录丢失。
 * 3. 侧边栏支持视角切换、搜索、排序切换和导出。
 * 4. 仅在视图状态变化时重渲染。
 * 5. SPA 路由切换时自动重置状态。
 * 6. 拦截目录边界滚轮，防止滚动穿透到页面。
 */

function filterLeafElements(nodes) {
    const elements = nodes.filter(node => node instanceof HTMLElement);
    if (elements.length <= 1) return elements;

    return elements.filter((node, idx) => {
        for (let i = 0; i < elements.length; i += 1) {
            if (i === idx) continue;
            if (node.contains(elements[i])) {
                return false;
            }
        }
        return true;
    });
}

const PLATFORM_CONFIGS = [
    {
        id: 'gemini',
        label: 'Gemini',
        hostMatcher: hostname => hostname === 'gemini.google.com',
        observerTarget: 'body',
        getMessagesByRole: (role) => {
            if (role === 'assistant') {
                const byModelResponse = document.querySelectorAll('[data-test-id="model-response"]');
                if (byModelResponse.length > 0) {
                    return filterLeafElements(Array.from(byModelResponse));
                }

                const fallbackAssistant = document.querySelectorAll(
                    '.model-response, [class*="model-response"], [data-test-id="assistant-response"], [data-test-id="model-answer"]'
                );
                return filterLeafElements(Array.from(fallbackAssistant));
            }

            const byDataTestId = document.querySelectorAll('[data-test-id="user-query"]');
            if (byDataTestId.length > 0) {
                return filterLeafElements(Array.from(byDataTestId));
            }

            const fallbackUser = document.querySelectorAll('.query-text, h2[data-test-id="user-query"]');
            return filterLeafElements(Array.from(fallbackUser));
        },
        extractMessageText: (node) => (node.innerText || '').trim()
    },
    {
        id: 'chatgpt',
        label: 'ChatGPT',
        hostMatcher: hostname => hostname === 'chatgpt.com' || hostname === 'chat.openai.com',
        observerTarget: 'body',
        getMessagesByRole: (role) => {
            const authorRole = role === 'assistant' ? 'assistant' : 'user';
            const byRole = document.querySelectorAll(`[data-message-author-role="${authorRole}"]`);
            if (byRole.length > 0) {
                return filterLeafElements(Array.from(byRole));
            }

            if (role === 'assistant') {
                const byAssistantTestId = document.querySelectorAll('[data-testid="assistant-message"], [data-testid*="assistant-message"]');
                if (byAssistantTestId.length > 0) {
                    return filterLeafElements(Array.from(byAssistantTestId));
                }
            } else {
                const byUserTestId = document.querySelectorAll('[data-testid="user-message"], [data-testid*="user-message"]');
                if (byUserTestId.length > 0) {
                    return filterLeafElements(Array.from(byUserTestId));
                }
            }

            return [];
        },
        extractMessageText: (node) => {
            const preferred = node.querySelector(
                '[class*="whitespace-pre-wrap"], .markdown, [class*="prose"], [data-message-content]'
            );
            return ((preferred || node).innerText || '').trim();
        }
    }
];

function resolvePlatformConfig() {
    const hostname = window.location.hostname;
    const matched = PLATFORM_CONFIGS.find(config => config.hostMatcher(hostname));
    if (matched) return matched;

    return {
        id: 'unknown',
        label: hostname,
        observerTarget: 'body',
        getMessagesByRole: () => [],
        extractMessageText: (node) => (node.innerText || '').trim()
    };
}

const ACTIVE_PLATFORM = resolvePlatformConfig();

const CONFIG = {
    SIDEBAR_ID: 'gemini-chat-navigator-sidebar',
    OBSERVER_TARGET: ACTIVE_PLATFORM.observerTarget,
    getMessagesByRole: ACTIVE_PLATFORM.getMessagesByRole,
    extractMessageText: ACTIVE_PLATFORM.extractMessageText
};

let updateTimeout = null;
let currentActiveKey = null;
let chatScrollContainer = null;
let lastUrl = window.location.href;
let indexVersion = 0;
let renderedIndexVersion = -1;
let renderedFilterQuery = '';
let renderedSortMode = '';
let renderedVisibleCount = -1;
let renderedViewMode = '';
let filterQuery = '';
let sortMode = 'asc';
let viewMode = 'user';

const VIEW_MODE_META = {
    user: {
        label: '提问',
        searchPlaceholder: '搜索提问...'
    },
    assistant: {
        label: '回答',
        searchPlaceholder: '搜索回答...'
    }
};

let keyToLoadedNode = new Map();
let nodeToLoadedKey = new WeakMap();
const indexedMessages = [];
const indexedMessageKeySet = new Set();

let isDragging = false;

function debounce(func, wait) {
    return function (...args) {
        const context = this;
        clearTimeout(updateTimeout);
        updateTimeout = setTimeout(() => func.apply(context, args), wait);
    };
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeForSearch(text) {
    return (text || '').toLowerCase();
}

function formatExportTimestamp(date) {
    const pad = value => String(value).padStart(2, '0');
    return [
        date.getFullYear(),
        pad(date.getMonth() + 1),
        pad(date.getDate())
    ].join('') + '-' + [
        pad(date.getHours()),
        pad(date.getMinutes()),
        pad(date.getSeconds())
    ].join('');
}

function getCurrentViewMeta() {
    return VIEW_MODE_META[viewMode] || VIEW_MODE_META.user;
}

function toListPreviewText(text) {
    const limit = viewMode === 'assistant' ? 90 : 50;
    if (!text || text.length <= limit) return text || '';
    return `${text.substring(0, limit)}...`;
}

function dedupeEntriesByKey(entries) {
    const out = [];
    const seen = new Set();

    entries.forEach((entry) => {
        if (!entry || !entry.key || seen.has(entry.key)) return;
        seen.add(entry.key);
        out.push(entry);
    });

    return out;
}

function findIndexedPositionByKey(key) {
    for (let i = 0; i < indexedMessages.length; i += 1) {
        if (indexedMessages[i].key === key) return i;
    }
    return -1;
}

function buildMessageKey(node, text, role) {
    const rolePrefix = role === 'assistant' ? 'assistant' : 'user';

    const directMessageId = node.getAttribute('data-message-id');
    if (directMessageId) return `${rolePrefix}:msgid:${directMessageId}`;

    const ancestorWithMessageId = node.closest('[data-message-id]');
    if (ancestorWithMessageId) {
        const ancestorMessageId = ancestorWithMessageId.getAttribute('data-message-id');
        if (ancestorMessageId) return `${rolePrefix}:msgid:${ancestorMessageId}`;
    }

    const directDataId = node.getAttribute('data-id');
    if (directDataId && directDataId.length > 6) return `${rolePrefix}:dataid:${directDataId}`;

    return `${rolePrefix}:text:${text}`;
}

function collectLoadedMessageEntriesAndMap() {
    const messageNodes = CONFIG.getMessagesByRole(viewMode);
    const loadedEntries = [];
    const loadedKeySet = new Set();

    keyToLoadedNode.clear();
    nodeToLoadedKey = new WeakMap();

    messageNodes.forEach((msgNode) => {
        const text = CONFIG.extractMessageText(msgNode);
        if (!text) return;

        const key = buildMessageKey(msgNode, text, viewMode);
        if (loadedKeySet.has(key)) return;

        const entry = { key, text };
        loadedEntries.push(entry);
        loadedKeySet.add(key);
        keyToLoadedNode.set(key, msgNode);
        nodeToLoadedKey.set(msgNode, key);
    });

    return loadedEntries;
}

function mergeLoadedEntriesIntoIndex(loadedEntries) {
    if (loadedEntries.length === 0) return false;

    let changed = false;

    if (indexedMessages.length === 0) {
        loadedEntries.forEach((entry) => {
            indexedMessages.push(entry);
            indexedMessageKeySet.add(entry.key);
            changed = true;
        });

        if (changed) indexVersion += 1;
        return changed;
    }

    const firstKnownIdx = loadedEntries.findIndex(entry => indexedMessageKeySet.has(entry.key));

    if (firstKnownIdx === -1) {
        loadedEntries.forEach((entry) => {
            if (indexedMessageKeySet.has(entry.key)) return;
            indexedMessages.push(entry);
            indexedMessageKeySet.add(entry.key);
            changed = true;
        });

        if (changed) indexVersion += 1;
        return changed;
    }

    const beforeFirstKnown = dedupeEntriesByKey(loadedEntries.slice(0, firstKnownIdx))
        .filter(entry => !indexedMessageKeySet.has(entry.key));
    if (beforeFirstKnown.length > 0) {
        indexedMessages.unshift(...beforeFirstKnown);
        beforeFirstKnown.forEach(entry => indexedMessageKeySet.add(entry.key));
        changed = true;
    }

    let anchorPos = findIndexedPositionByKey(loadedEntries[firstKnownIdx].key);
    if (anchorPos === -1) {
        loadedEntries.forEach((entry) => {
            if (indexedMessageKeySet.has(entry.key)) return;
            indexedMessages.push(entry);
            indexedMessageKeySet.add(entry.key);
            changed = true;
        });

        if (changed) indexVersion += 1;
        return changed;
    }

    for (let i = firstKnownIdx + 1; i < loadedEntries.length; i += 1) {
        const entry = loadedEntries[i];
        if (indexedMessageKeySet.has(entry.key)) {
            const existingPos = findIndexedPositionByKey(entry.key);
            if (existingPos !== -1) anchorPos = existingPos;
            continue;
        }

        anchorPos += 1;
        indexedMessages.splice(anchorPos, 0, entry);
        indexedMessageKeySet.add(entry.key);
        changed = true;
    }

    if (changed) indexVersion += 1;
    return changed;
}

function findLoadedMessageNodeByKey(key) {
    if (!key) return null;
    return keyToLoadedNode.get(key) || null;
}

function isScrollableElement(node) {
    if (!(node instanceof HTMLElement)) return false;

    const style = window.getComputedStyle(node);
    const canScrollY = /(auto|scroll|overlay)/.test(style.overflowY);
    if (!canScrollY) return false;

    return node.scrollHeight > node.clientHeight + 8;
}

function resolveChatScrollContainer() {
    if (chatScrollContainer && document.contains(chatScrollContainer)) {
        return chatScrollContainer;
    }

    const messageNodes = CONFIG.getMessagesByRole(viewMode);
    const probeNode = messageNodes[0] || document.querySelector('main') || document.body;

    let current = probeNode;
    while (current && current !== document.body) {
        if (isScrollableElement(current)) {
            chatScrollContainer = current;
            return chatScrollContainer;
        }
        current = current.parentElement;
    }

    chatScrollContainer = document.scrollingElement || document.documentElement;
    return chatScrollContainer;
}

async function ensureMessageLoadedForNavigation(key, maxAttempts = 18) {
    let node = findLoadedMessageNodeByKey(key);
    if (node) return node;

    const container = resolveChatScrollContainer();
    if (!container) return null;

    for (let i = 0; i < maxAttempts; i += 1) {
        const before = container.scrollTop;
        const step = Math.max(300, Math.floor(container.clientHeight * 0.8));
        container.scrollBy({ top: -step, behavior: 'auto' });
        await sleep(180);
        updateSidebar();

        node = findLoadedMessageNodeByKey(key);
        if (node) return node;

        if (container.scrollTop >= before - 1) {
            break;
        }
    }

    return null;
}

async function ensureMessageLoadedFromBottom(key, maxAttempts = 18) {
    let node = findLoadedMessageNodeByKey(key);
    if (node) return node;

    const container = resolveChatScrollContainer();
    if (!container) return null;

    for (let i = 0; i < maxAttempts; i += 1) {
        const before = container.scrollTop;
        const step = Math.max(300, Math.floor(container.clientHeight * 0.8));
        container.scrollBy({ top: step, behavior: 'auto' });
        await sleep(150);
        updateSidebar();

        node = findLoadedMessageNodeByKey(key);
        if (node) return node;

        if (container.scrollTop <= before + 1) {
            break;
        }
    }

    return null;
}

function findSidebarItemByKey(key) {
    if (!key) return null;
    const listContainer = document.getElementById('gcn-list-container');
    if (!listContainer) return null;

    const items = listContainer.querySelectorAll('.gcn-item');
    for (const item of items) {
        if (item.dataset.gcnKey === key) {
            return item;
        }
    }

    return null;
}

async function jumpToLatestItem() {
    if (indexedMessages.length === 0) return;

    const latestEntry = indexedMessages[indexedMessages.length - 1];
    if (!latestEntry) return;

    if (filterQuery) {
        filterQuery = '';
        const searchInput = document.getElementById('gcn-search-input');
        if (searchInput) searchInput.value = '';
        updateSidebar();
    }

    updateHighlight(latestEntry.key);

    let targetNode = findLoadedMessageNodeByKey(latestEntry.key);
    if (!targetNode) {
        targetNode = await ensureMessageLoadedFromBottom(latestEntry.key);
    }

    if (targetNode) {
        targetNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    const item = findSidebarItemByKey(latestEntry.key);
    if (item) {
        item.scrollIntoView({ behavior: 'smooth', block: sortMode === 'asc' ? 'end' : 'start' });
    }
}

function getVisibleEntries() {
    let entries = indexedMessages;

    if (filterQuery) {
        entries = entries.filter(entry => normalizeForSearch(entry.text).includes(filterQuery));
    }

    if (sortMode === 'desc') {
        entries = entries.slice().reverse();
    }

    return entries;
}

function updateSortButtonLabel() {
    const sortBtn = document.getElementById('gcn-sort-btn');
    if (!sortBtn) return;

    sortBtn.innerText = sortMode === 'asc' ? '从旧到新' : '从新到旧';
    sortBtn.title = '切换排序';
}

function updateViewButtonLabel() {
    const viewBtn = document.getElementById('gcn-view-btn');
    if (!viewBtn) return;

    const meta = getCurrentViewMeta();
    viewBtn.innerText = meta.label;
    viewBtn.title = '切换视角';
}

function updateSearchPlaceholder() {
    const searchInput = document.getElementById('gcn-search-input');
    if (!searchInput) return;

    const meta = getCurrentViewMeta();
    searchInput.placeholder = meta.searchPlaceholder;
}

function updateHeaderStatus(visibleCount) {
    const title = document.getElementById('gcn-title');
    if (!title) return;
    const meta = getCurrentViewMeta();

    if (!filterQuery) {
        title.innerText = `${meta.label}导航 (${indexedMessages.length})`;
        return;
    }

    title.innerText = `${meta.label}导航 (${visibleCount}/${indexedMessages.length})`;
}

function exportCurrentView() {
    const entries = getVisibleEntries();
    if (entries.length === 0) return;

    const now = new Date();
    const meta = getCurrentViewMeta();
    const lines = [
        `平台: ${ACTIVE_PLATFORM.label}`,
        `页面: ${window.location.href}`,
        `视角: ${meta.label}`,
        `导出时间: ${now.toISOString()}`,
        `可见条目: ${entries.length}`,
        ''
    ];

    entries.forEach((entry, idx) => {
        lines.push(`${idx + 1}. ${entry.text}`);
    });

    const content = `${lines.join('\n')}\n`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `聊天目录-${meta.label}-${ACTIVE_PLATFORM.id}-${formatExportTimestamp(now)}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 800);
}

function bindSidebarControls() {
    const sidebar = document.getElementById(CONFIG.SIDEBAR_ID);
    if (!sidebar || sidebar.dataset.gcnControlsBound === '1') return;
    sidebar.dataset.gcnControlsBound = '1';

    const searchInput = document.getElementById('gcn-search-input');
    if (searchInput) {
        searchInput.value = '';
        searchInput.addEventListener('input', () => {
            filterQuery = normalizeForSearch(searchInput.value.trim());
            updateSidebar();
        });
        searchInput.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            searchInput.value = '';
            filterQuery = '';
            updateSidebar();
        });
    }

    const sortBtn = document.getElementById('gcn-sort-btn');
    if (sortBtn) {
        sortBtn.addEventListener('click', (e) => {
            e.preventDefault();
            sortMode = sortMode === 'asc' ? 'desc' : 'asc';
            updateSortButtonLabel();
            updateSidebar();
        });
    }

    const latestBtn = document.getElementById('gcn-latest-btn');
    if (latestBtn) {
        latestBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            await jumpToLatestItem();
        });
    }

    const viewBtn = document.getElementById('gcn-view-btn');
    if (viewBtn) {
        viewBtn.addEventListener('click', (e) => {
            e.preventDefault();
            viewMode = viewMode === 'user' ? 'assistant' : 'user';
            updateViewButtonLabel();
            updateSearchPlaceholder();
            resetIndexedData();
            updateSidebar();
        });
    }

    const exportBtn = document.getElementById('gcn-export-btn');
    if (exportBtn) {
        exportBtn.addEventListener('click', (e) => {
            e.preventDefault();
            exportCurrentView();
        });
    }

    updateSortButtonLabel();
    updateViewButtonLabel();
    updateSearchPlaceholder();
}

function bindSidebarWheelInterceptor(listContainer) {
    if (!listContainer || listContainer.dataset.gcnWheelInterceptorBound === '1') return;

    listContainer.dataset.gcnWheelInterceptorBound = '1';

    listContainer.addEventListener('wheel', (e) => {
        const atTop = listContainer.scrollTop <= 0;
        const atBottom = listContainer.scrollTop + listContainer.clientHeight >= listContainer.scrollHeight - 1;
        const scrollingUp = e.deltaY < 0;
        const scrollingDown = e.deltaY > 0;

        if ((atTop && scrollingUp) || (atBottom && scrollingDown)) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, { passive: false });
}

async function handleListItemClick(item) {
    const key = item.dataset.gcnKey;
    if (!key) return;

    updateHighlight(key);

    let targetNode = findLoadedMessageNodeByKey(key);
    if (!targetNode) {
        targetNode = await ensureMessageLoadedForNavigation(key);
    }

    if (targetNode) {
        targetNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function bindSidebarListClick(listContainer) {
    if (!listContainer || listContainer.dataset.gcnListClickBound === '1') return;

    listContainer.dataset.gcnListClickBound = '1';

    listContainer.addEventListener('click', async (e) => {
        const target = e.target instanceof Element ? e.target : null;
        const item = target ? target.closest('.gcn-item') : null;
        if (!item) return;

        e.preventDefault();
        await handleListItemClick(item);
    });
}

function bindSidebarOutsideCollapse(sidebar) {
    if (!sidebar || sidebar.dataset.gcnOutsideCollapseBound === '1') return;
    sidebar.dataset.gcnOutsideCollapseBound = '1';

    document.addEventListener('click', (e) => {
        if (sidebar.classList.contains('collapsed')) return;

        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;
        if (target.closest(`#${CONFIG.SIDEBAR_ID}`)) return;

        sidebar.classList.add('collapsed');
    });
}

function getOrInitSidebar() {
    const SIDEBAR_ID = CONFIG.SIDEBAR_ID;
    let sidebar = document.getElementById(SIDEBAR_ID);

    if (!sidebar) {
        sidebar = document.createElement('div');
        sidebar.id = SIDEBAR_ID;
        sidebar.classList.add('collapsed');

        const toggleBtn = document.createElement('div');
        toggleBtn.id = 'gemini-chat-navigator-toggle';
        toggleBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>';
        toggleBtn.title = '拖动调整位置 | 点击折叠或展开';

        const toggleHitArea = document.createElement('div');
        toggleHitArea.id = 'gemini-chat-navigator-toggle-hit-area';
        toggleHitArea.title = '点击这里也可折叠或展开';
        toggleHitArea.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            sidebar.classList.toggle('collapsed');
        };

        toggleBtn.onmousedown = (e) => {
            isDragging = false;
            const startY = e.clientY;

            const handleMouseMove = (moveEvent) => {
                const dy = moveEvent.clientY - startY;
                if (Math.abs(dy) > 5) isDragging = true;

                if (isDragging) {
                    const newTopPct = (moveEvent.clientY / window.innerHeight) * 100;
                    sidebar.style.top = `${Math.max(10, Math.min(90, newTopPct))}%`;
                }
            };

            const handleMouseUp = () => {
                document.removeEventListener('mousemove', handleMouseMove);
                document.removeEventListener('mouseup', handleMouseUp);
            };

            document.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);
        };

        toggleBtn.onclick = (e) => {
            e.stopPropagation();
            if (!isDragging) sidebar.classList.toggle('collapsed');
        };

        sidebar.appendChild(toggleHitArea);
        sidebar.appendChild(toggleBtn);

        const header = document.createElement('div');
        header.className = 'gcn-header';
        const title = document.createElement('div');
        title.id = 'gcn-title';
        title.className = 'gcn-title';
        title.innerText = '提问导航 (0)';
        header.appendChild(title);

        const toolbar = document.createElement('div');
        toolbar.className = 'gcn-toolbar';

        const viewBtn = document.createElement('button');
        viewBtn.id = 'gcn-view-btn';
        viewBtn.className = 'gcn-btn';
        viewBtn.type = 'button';
        viewBtn.innerText = '提问';
        toolbar.appendChild(viewBtn);

        const sortBtn = document.createElement('button');
        sortBtn.id = 'gcn-sort-btn';
        sortBtn.className = 'gcn-btn';
        sortBtn.type = 'button';
        sortBtn.innerText = '从旧到新';
        toolbar.appendChild(sortBtn);

        const latestBtn = document.createElement('button');
        latestBtn.id = 'gcn-latest-btn';
        latestBtn.className = 'gcn-btn';
        latestBtn.type = 'button';
        latestBtn.innerText = '最新';
        toolbar.appendChild(latestBtn);

        const exportBtn = document.createElement('button');
        exportBtn.id = 'gcn-export-btn';
        exportBtn.className = 'gcn-btn';
        exportBtn.type = 'button';
        exportBtn.innerText = '导出';
        toolbar.appendChild(exportBtn);

        header.appendChild(toolbar);

        const searchInput = document.createElement('input');
        searchInput.id = 'gcn-search-input';
        searchInput.className = 'gcn-search';
        searchInput.type = 'search';
        searchInput.placeholder = '搜索提问...';
        searchInput.autocomplete = 'off';
        header.appendChild(searchInput);

        sidebar.appendChild(header);

        const listContainer = document.createElement('div');
        listContainer.id = 'gcn-list-container';
        sidebar.appendChild(listContainer);

        document.body.appendChild(sidebar);
    }

    const listContainer = document.getElementById('gcn-list-container');
    bindSidebarOutsideCollapse(sidebar);
    bindSidebarControls();
    bindSidebarWheelInterceptor(listContainer);
    bindSidebarListClick(listContainer);
    return listContainer;
}

function findClosestLoadedMessage() {
    const loadedNodes = Array.from(keyToLoadedNode.values());
    if (loadedNodes.length === 0) return null;

    const viewportMiddle = window.innerHeight / 2;
    let closestNode = null;
    let closestDistance = Infinity;

    loadedNodes.forEach((msgNode) => {
        const rect = msgNode.getBoundingClientRect();
        const msgMiddle = rect.top + rect.height / 2;
        const distance = Math.abs(msgMiddle - viewportMiddle);

        if (distance < closestDistance) {
            closestDistance = distance;
            closestNode = msgNode;
        }
    });

    if (!closestNode) return null;
    const key = nodeToLoadedKey.get(closestNode) || null;
    if (!key) return null;

    return { node: closestNode, key };
}

function updateHighlight(key) {
    if (key === currentActiveKey) return;

    const currentActive = document.querySelector('#gcn-list-container .gcn-item.active');
    if (currentActive) {
        currentActive.classList.remove('active');
    }

    if (key) {
        const items = document.querySelectorAll('#gcn-list-container .gcn-item');
        items.forEach((item) => {
            if (item.dataset.gcnKey === key) {
                item.classList.add('active');
            }
        });
    }

    currentActiveKey = key;
}

function startPositionTracking() {
    let lastActiveKey = null;

    function checkPosition() {
        if (document.hidden) {
            requestAnimationFrame(checkPosition);
            return;
        }

        const closest = findClosestLoadedMessage();
        if (closest && closest.key && closest.key !== lastActiveKey) {
            lastActiveKey = closest.key;
            updateHighlight(closest.key);
        }

        requestAnimationFrame(checkPosition);
    }

    requestAnimationFrame(checkPosition);
}

function renderSidebarItems(listContainer, visibleEntries) {
    const fragment = document.createDocumentFragment();
    const meta = getCurrentViewMeta();

    if (visibleEntries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'gcn-empty';
        empty.innerText = filterQuery ? `没有匹配的${meta.label}` : `暂未索引到${meta.label}`;
        fragment.appendChild(empty);
    } else {
        visibleEntries.forEach((entry) => {
            const item = document.createElement('a');
            item.className = 'gcn-item';
            item.href = '#';
            item.dataset.gcnKey = entry.key;
            item.innerText = toListPreviewText(entry.text);

            if (entry.key === currentActiveKey) {
                item.classList.add('active');
            }

            fragment.appendChild(item);
        });
    }

    listContainer.innerHTML = '';
    listContainer.appendChild(fragment);
    renderedFilterQuery = filterQuery;
    renderedSortMode = sortMode;
    renderedViewMode = viewMode;
    renderedIndexVersion = indexVersion;
    renderedVisibleCount = visibleEntries.length;
    updateHeaderStatus(visibleEntries.length);
}

function updateSidebar() {
    const listContainer = getOrInitSidebar();
    if (!listContainer) return;

    const scrollTop = listContainer.scrollTop;
    const loadedEntries = collectLoadedMessageEntriesAndMap();
    const changed = mergeLoadedEntriesIntoIndex(loadedEntries);
    const visibleEntries = getVisibleEntries();

    const needRerender = changed
        || renderedIndexVersion !== indexVersion
        || renderedFilterQuery !== filterQuery
        || renderedSortMode !== sortMode
        || renderedVisibleCount !== visibleEntries.length
        || renderedViewMode !== viewMode;

    if (needRerender) {
        renderSidebarItems(listContainer, visibleEntries);
        const maxScrollTop = Math.max(0, listContainer.scrollHeight - listContainer.clientHeight);
        listContainer.scrollTop = Math.min(scrollTop, maxScrollTop);
    }
}

function resetIndexedData() {
    keyToLoadedNode.clear();
    nodeToLoadedKey = new WeakMap();
    indexedMessages.length = 0;
    indexedMessageKeySet.clear();
    currentActiveKey = null;
    chatScrollContainer = null;
    renderedVisibleCount = -1;
    renderedViewMode = '';
    indexVersion += 1;
    renderedIndexVersion = -1;
}

function resetNavigatorState() {
    resetIndexedData();
    filterQuery = '';
    renderedFilterQuery = '';
    renderedSortMode = '';

    const searchInput = document.getElementById('gcn-search-input');
    if (searchInput) {
        searchInput.value = '';
    }

    updateSortButtonLabel();
    updateViewButtonLabel();
    updateSearchPlaceholder();
}

function startRouteWatcher() {
    window.setInterval(() => {
        const currentUrl = window.location.href;
        if (currentUrl === lastUrl) return;

        lastUrl = currentUrl;
        resetNavigatorState();
        updateSidebar();
    }, 700);
}

function init() {
    console.log(`[AI 聊天导航] V17 已在 ${ACTIVE_PLATFORM.label} 启动`);
    updateSidebar();
    startPositionTracking();
    startRouteWatcher();

    const observer = new MutationObserver(debounce(() => updateSidebar(), 1200));
    const targetNode = document.querySelector(CONFIG.OBSERVER_TARGET) || document.body;
    observer.observe(targetNode, { childList: true, subtree: true, characterData: true });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
