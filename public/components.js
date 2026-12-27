'use strict';
// QuizArena Components Library
// Reusable, modular UI components for the quiz platform

// =====================================================================
// ICON COMPONENTS (using Lucide)
// =====================================================================
const Icons = {
    // Navigation
    home: () => lucide.createIcon('home'),
    dashboard: () => lucide.createIcon('layout-dashboard'),
    users: () => lucide.createIcon('users'),
    settings: () => lucide.createIcon('settings'),
    logout: () => lucide.createIcon('log-out'),
    
    // Quiz & Questions
    question: () => lucide.createIcon('help-circle'),
    timer: () => lucide.createIcon('timer'),
    check: () => lucide.createIcon('check-circle'),
    x: () => lucide.createIcon('x-circle'),
    trophy: () => lucide.createIcon('trophy'),
    award: () => lucide.createIcon('award'),
    
    // Actions
    add: () => lucide.createIcon('plus'),
    edit: () => lucide.createIcon('edit-2'),
    delete: () => lucide.createIcon('trash-2'),
    refresh: () => lucide.createIcon('refresh-cw'),
    download: () => lucide.createIcon('download'),
    upload: () => lucide.createIcon('upload'),
    
    // Status
    eye: () => lucide.createIcon('eye'),
    eyeOff: () => lucide.createIcon('eye-off'),
    lock: () => lucide.createIcon('lock'),
    unlock: () => lucide.createIcon('unlock'),
    warning: () => lucide.createIcon('alert-triangle'),
    info: () => lucide.createIcon('info'),
    
    // Media
    volume: () => lucide.createIcon('volume-2'),
    volumeOff: () => lucide.createIcon('volume-x'),
    bell: () => lucide.createIcon('bell'),
    
    // Arrows & Navigation
    chevronRight: () => lucide.createIcon('chevron-right'),
    chevronLeft: () => lucide.createIcon('chevron-left'),
    chevronDown: () => lucide.createIcon('chevron-down'),
    chevronUp: () => lucide.createIcon('chevron-up'),
    arrowRight: () => lucide.createIcon('arrow-right'),
    external: () => lucide.createIcon('external-link'),
    
    // Categories
    globe: () => lucide.createIcon('globe'),
    science: () => lucide.createIcon('flask-conical'),
    history: () => lucide.createIcon('book-open'),
    sports: () => lucide.createIcon('trophy'),
    misc: () => lucide.createIcon('package'),
    
    // Admin
    shield: () => lucide.createIcon('shield'),
    key: () => lucide.createIcon('key'),
    userPlus: () => lucide.createIcon('user-plus'),
    filter: () => lucide.createIcon('filter'),
    search: () => lucide.createIcon('search'),
    menu: () => lucide.createIcon('menu'),
    
    // Data
    chart: () => lucide.createIcon('bar-chart-2'),
    list: () => lucide.createIcon('list'),
    grid: () => lucide.createIcon('grid'),
    calendar: () => lucide.createIcon('calendar'),
    clock: () => lucide.createIcon('clock'),
    
    // Communication
    message: () => lucide.createIcon('message-square'),
    mail: () => lucide.createIcon('mail'),
    send: () => lucide.createIcon('send'),
    
    // Loading
    loader: () => lucide.createIcon('loader-2'),
    
    // Create icon element
    create: (iconName, size = 20, color = 'currentColor', className = '') => {
        const icon = Icons[iconName] ? Icons[iconName]() : lucide.createIcon('help-circle');
        const svg = h('svg', { 
            width: size, 
            height: size, 
            viewBox: '0 0 24 24', 
            fill: 'none', 
            stroke: color,
            'stroke-width': 2,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            class: `icon ${className}`
        });
        // In real implementation, this would be replaced with actual Lucide SVG
        // For now, we'll use a placeholder and Lucide will replace it
        return h('i', { 
            class: `icon-placeholder ${className}`,
            'data-icon': iconName,
            'data-size': size,
            'data-color': color
        });
    }
};

// =====================================================================
// UI COMPONENTS
// =====================================================================

// Button Component
function Button({ 
    text = '', 
    icon = null, 
    variant = 'primary', // primary, secondary, ghost, danger, success, warning
    size = 'md', // sm, md, lg
    onClick = () => {},
    disabled = false,
    loading = false,
    fullWidth = false,
    type = 'button',
    className = ''
}) {
    const btnClass = `btn btn-${variant} btn-${size} ${fullWidth ? 'btn-full' : ''} ${loading ? 'loading' : ''} ${className}`;
    
    return h('button', {
        type,
        class: btnClass,
        onclick: !disabled && !loading ? onClick : null,
        disabled: disabled || loading
    },
        loading ? Icons.create('loader', 16) : null,
        icon && !loading ? Icons.create(icon, 16) : null,
        text ? h('span', { class: 'btn-text' }, text) : null
    );
}

// Card Component
function Card({ 
    title = '', 
    subtitle = '',
    children,
    headerAction = null,
    footer = null,
    variant = 'default', // default, elevated, bordered, filled
    padding = true,
    className = ''
}) {
    const cardClass = `card card-${variant} ${padding ? 'card-padded' : ''} ${className}`;
    
    return h('div', { class: cardClass },
        (title || subtitle || headerAction) ? h('div', { class: 'card-header' },
            h('div', { class: 'card-title' },
                title ? h('h3', null, title) : null,
                subtitle ? h('p', { class: 'card-subtitle' }, subtitle) : null
            ),
            headerAction ? h('div', { class: 'card-header-action' }, headerAction) : null
        ) : null,
        h('div', { class: 'card-body' }, children),
        footer ? h('div', { class: 'card-footer' }, footer) : null
    );
}

// Input Component
function Input({
    type = 'text',
    placeholder = '',
    value = '',
    onChange = () => {},
    label = '',
    error = '',
    helper = '',
    icon = null,
    disabled = false,
    required = false,
    className = '',
    ...props
}) {
    const inputId = `input-${Math.random().toString(36).substr(2, 9)}`;
    
    return h('div', { class: `input-group ${error ? 'has-error' : ''} ${className}` },
        label ? h('label', { for: inputId, class: 'input-label' }, label, required ? h('span', { class: 'required' }, '*') : null) : null,
        h('div', { class: 'input-wrapper' },
            icon ? h('div', { class: 'input-icon' }, Icons.create(icon, 18)) : null,
            h('input', {
                id: inputId,
                type,
                placeholder,
                value,
                oninput: (e) => onChange(e.target.value),
                disabled,
                required,
                class: `input ${icon ? 'has-icon' : ''}`,
                ...props
            })
        ),
        error ? h('div', { class: 'input-error' }, Icons.create('warning', 14), error) : null,
        helper ? h('div', { class: 'input-helper' }, helper) : null
    );
}

// Table Component
function Table({
    columns = [],
    data = [],
    onRowClick = null,
    emptyMessage = 'No data available',
    loading = false,
    striped = true,
    hoverable = true,
    className = ''
}) {
    const tableClass = `table ${striped ? 'table-striped' : ''} ${hoverable ? 'table-hover' : ''} ${className}`;
    
    return h('div', { class: 'table-container' },
        loading ? h('div', { class: 'table-loading' }, Icons.create('loader', 24), 'Loading...') : null,
        h('table', { class: tableClass },
            h('thead', null,
                h('tr', null,
                    columns.map(col => h('th', { 
                        style: col.width ? `width: ${col.width}` : '',
                        class: col.align ? `text-${col.align}` : ''
                    }, col.title))
                )
            ),
            h('tbody', null,
                data.length === 0 ? 
                    h('tr', null, h('td', { colspan: columns.length, class: 'table-empty' }, 
                        h('div', { class: 'empty-state' },
                            Icons.create('info', 48),
                            emptyMessage
                        )
                    )) :
                    data.map((row, rowIndex) => h('tr', {
                        onclick: onRowClick ? () => onRowClick(row) : null,
                        class: onRowClick ? 'clickable' : ''
                    },
                        columns.map((col, colIndex) => h('td', {
                            style: col.align ? `text-align: ${col.align}` : '',
                            class: col.className || ''
                        }, 
                            typeof col.render === 'function' ? col.render(row, rowIndex) : row[col.key]
                        ))
                    ))
            )
        )
    );
}

// Modal Component
function Modal({
    title = '',
    children,
    onClose = () => {},
    open = false,
    size = 'md', // sm, md, lg, xl
    actions = [],
    closeOnOutsideClick = true,
    className = ''
}) {
    if (!open) return null;
    
    const modalClass = `modal modal-${size} ${className}`;
    
    const handleOutsideClick = (e) => {
        if (closeOnOutsideClick && e.target.classList.contains('modal-overlay')) {
            onClose();
        }
    };
    
    return h('div', { class: 'modal-overlay', onclick: handleOutsideClick },
        h('div', { class: modalClass },
            h('div', { class: 'modal-header' },
                h('h3', null, title),
                Button({
                    icon: 'x',
                    variant: 'ghost',
                    size: 'sm',
                    onClick: onClose,
                    className: 'modal-close'
                })
            ),
            h('div', { class: 'modal-body' }, children),
            actions.length > 0 ? h('div', { class: 'modal-footer' },
                ...actions.map(action => Button(action))
            ) : null
        )
    );
}

// Tabs Component
function Tabs({
    tabs = [],
    activeTab = 0,
    onChange = () => {},
    variant = 'default', // default, pills, underlined
    fullWidth = false,
    className = ''
}) {
    const tabsClass = `tabs tabs-${variant} ${fullWidth ? 'tabs-full' : ''} ${className}`;
    
    return h('div', { class: tabsClass },
        h('div', { class: 'tabs-header' },
            ...tabs.map((tab, index) => 
                h('button', {
                    class: `tab ${index === activeTab ? 'active' : ''}`,
                    onclick: () => onChange(index)
                },
                    tab.icon ? Icons.create(tab.icon, 16) : null,
                    tab.label
                )
            )
        ),
        h('div', { class: 'tabs-content' },
            tabs[activeTab]?.content || null
        )
    );
}

// Badge Component
function Badge({
    text = '',
    variant = 'default', // default, primary, secondary, success, warning, danger
    icon = null,
    rounded = false,
    className = ''
}) {
    const badgeClass = `badge badge-${variant} ${rounded ? 'badge-rounded' : ''} ${className}`;
    
    return h('span', { class: badgeClass },
        icon ? Icons.create(icon, 12) : null,
        text
    );
}

// Progress Component
function Progress({
    value = 0,
    max = 100,
    label = '',
    showValue = false,
    variant = 'primary', // primary, success, warning, danger
    size = 'md', // sm, md, lg
    className = ''
}) {
    const percentage = Math.min(100, Math.max(0, (value / max) * 100));
    
    return h('div', { class: `progress progress-${variant} progress-${size} ${className}` },
        (label || showValue) ? h('div', { class: 'progress-label' },
            label ? h('span', null, label) : null,
            showValue ? h('span', { class: 'progress-value' }, `${Math.round(percentage)}%`) : null
        ) : null,
        h('div', { class: 'progress-bar' },
            h('div', { 
                class: 'progress-fill',
                style: `width: ${percentage}%`
            })
        )
    );
}

// Alert Component
function Alert({
    title = '',
    message = '',
    variant = 'info', // info, success, warning, danger
    icon = null,
    dismissible = false,
    onDismiss = () => {},
    className = ''
}) {
    const defaultIcons = {
        info: 'info',
        success: 'check',
        warning: 'alert-triangle',
        danger: 'x-circle'
    };
    
    const alertIcon = icon || defaultIcons[variant];
    
    return h('div', { class: `alert alert-${variant} ${className}` },
        h('div', { class: 'alert-icon' }, Icons.create(alertIcon, 20)),
        h('div', { class: 'alert-content' },
            title ? h('h4', null, title) : null,
            message ? h('p', null, message) : null
        ),
        dismissible ? h('button', {
            class: 'alert-close',
            onclick: onDismiss
        }, Icons.create('x', 16)) : null
    );
}

// Avatar Component
function Avatar({
    src = '',
    alt = '',
    size = 'md', // sm, md, lg, xl
    variant = 'circle', // circle, square, rounded
    placeholder = '',
    className = ''
}) {
    const avatarClass = `avatar avatar-${size} avatar-${variant} ${className}`;
    
    if (src) {
        return h('img', { src, alt, class: avatarClass });
    }
    
    return h('div', { class: avatarClass },
        placeholder ? h('span', null, placeholder.charAt(0).toUpperCase()) : Icons.create('user', 16)
    );
}

// Dropdown Component
function Dropdown({
    trigger,
    items = [],
    placement = 'bottom-start',
    className = ''
}) {
    const dropdownId = `dropdown-${Math.random().toString(36).substr(2, 9)}`;
    let isOpen = false;
    
    const toggleDropdown = () => {
        isOpen = !isOpen;
        // In a real implementation, we'd update the DOM
        // For now, this is a simplified version
    };
    
    return h('div', { class: `dropdown ${className}` },
        h('div', { 
            class: 'dropdown-trigger',
            onclick: toggleDropdown
        }, trigger),
        isOpen ? h('div', { class: `dropdown-menu dropdown-${placement}` },
            ...items.map((item, index) => 
                item.type === 'divider' ? 
                    h('div', { class: 'dropdown-divider' }) :
                    h('button', {
                        class: `dropdown-item ${item.danger ? 'danger' : ''}`,
                        onclick: item.onClick
                    },
                        item.icon ? Icons.create(item.icon, 16) : null,
                        item.label
                    )
            )
        ) : null
    );
}

// =====================================================================
// LAYOUT COMPONENTS
// =====================================================================

// Sidebar Component
function Sidebar({ 
    logo = null,
    menuItems = [],
    activePath = '',
    footer = null,
    collapsed = false,
    onToggle = () => {}
}) {
    return h('aside', { class: `sidebar ${collapsed ? 'collapsed' : ''}` },
        h('div', { class: 'sidebar-header' },
            logo || h('div', { class: 'sidebar-logo' },
                Icons.create('award', 24),
                !collapsed ? h('span', null, 'QuizArena') : null
            ),
            !collapsed ? Button({
                icon: 'chevron-left',
                variant: 'ghost',
                size: 'sm',
                onClick: onToggle,
                className: 'sidebar-toggle'
            }) : null
        ),
        h('nav', { class: 'sidebar-nav' },
            ...menuItems.map(item => 
                h('a', {
                    href: item.path,
                    class: `sidebar-item ${activePath === item.path ? 'active' : ''}`,
                    onclick: (e) => {
                        if (item.onClick) {
                            e.preventDefault();
                            item.onClick();
                        }
                    }
                },
                    Icons.create(item.icon, 20),
                    !collapsed ? h('span', null, item.label) : null,
                    item.badge ? Badge({
                        text: item.badge,
                        variant: 'primary',
                        className: 'sidebar-badge'
                    }) : null
                )
            )
        ),
        footer ? h('div', { class: 'sidebar-footer' }, footer) : null
    );
}

// Header Component
function Header({
    title = '',
    breadcrumbs = [],
    actions = [],
    showUserMenu = true,
    user = null
}) {
    return h('header', { class: 'page-header' },
        h('div', { class: 'header-left' },
            breadcrumbs.length > 0 ? h('div', { class: 'breadcrumbs' },
                ...breadcrumbs.map((crumb, index) => 
                    h('span', { class: 'breadcrumb-item' },
                        index < breadcrumbs.length - 1 ? 
                            h('a', { href: crumb.path }, crumb.label) :
                            h('span', null, crumb.label),
                        index < breadcrumbs.length - 1 ? Icons.create('chevron-right', 12) : null
                    )
                )
            ) : null,
            title ? h('h1', null, title) : null
        ),
        h('div', { class: 'header-right' },
            ...actions,
            showUserMenu && user ? Dropdown({
                trigger: h('div', { class: 'user-menu-trigger' },
                    Avatar({
                        src: user.avatar,
                        placeholder: user.name,
                        size: 'sm'
                    }),
                    h('span', null, user.name),
                    Icons.create('chevron-down', 16)
                ),
                items: [
                    { label: 'Profile', icon: 'user', onClick: () => {} },
                    { label: 'Settings', icon: 'settings', onClick: () => {} },
                    { type: 'divider' },
                    { label: 'Logout', icon: 'logout', onClick: () => {}, danger: true }
                ]
            }) : null
        )
    );
}

// Page Layout Component
function PageLayout({
    sidebar = true,
    header = true,
    children,
    sidebarProps = {},
    headerProps = {}
}) {
    return h('div', { class: 'page-layout' },
        sidebar ? Sidebar(sidebarProps) : null,
        h('div', { class: 'page-content' },
            header ? Header(headerProps) : null,
            h('main', { class: 'main-content' }, children)
        )
    );
}

// =====================================================================
// EXPORT ALL COMPONENTS
// =====================================================================
window.Components = {
    Icons,
    Button,
    Card,
    Input,
    Table,
    Modal,
    Tabs,
    Badge,
    Progress,
    Alert,
    Avatar,
    Dropdown,
    Sidebar,
    Header,
    PageLayout
};