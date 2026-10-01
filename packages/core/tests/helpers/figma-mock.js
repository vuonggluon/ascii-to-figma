// ============================================================================
// In-memory Figma Plugin API mock used to run figma-plugin/code.js under Node.
// It models the calls the engine makes and Figma's rules that matter for it
// (FILL needs an auto-layout parent, fonts must be loaded before editing text,
// setProperties rejects unknown keys / variant values...). Like
// documentAccess: "dynamic-page", deprecated synchronous APIs throw.
// ============================================================================

import fs from "node:fs";
import vm from "node:vm";

const PLUGIN_SOURCE_URL = new URL("../../../../figma-plugin/code.js", import.meta.url);
const MIXED = Symbol("figma.mixed");
const PRIMARY_ALIGN = ["MIN", "MAX", "CENTER", "SPACE_BETWEEN"];
const COUNTER_ALIGN = ["MIN", "MAX", "CENTER", "BASELINE"];
const QUIET_CONSOLE = { log() {}, warn() {}, error: (...args) => console.error(...args) };

function dynamicPageError(api) {
  return new Error(`Cannot call ${api} with documentAccess: dynamic-page — use the async API`);
}

function freezePaints(paints) {
  if (!Array.isArray(paints)) throw new Error("Paints must be an array");
  return Object.freeze(paints.map(paint => {
    if (paint.type === "SOLID") {
      const color = paint.color || {};
      for (const channel of ["r", "g", "b"]) {
        const value = color[channel];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
          throw new Error(`Invalid paint color ${JSON.stringify(color)}`);
        }
      }
    }
    return Object.freeze({ ...paint });
  }));
}

function pageOf(node) {
  let current = node;
  while (current && current.type !== "PAGE") current = current.parent;
  return current;
}

class MockNode {
  constructor(mock, type, props = {}) {
    this._mock = mock;
    this.type = type;
    this.id = props.id || mock.nextId();
    this.name = props.name ?? type;
    this.parent = null;
    this.removed = false;
    this.x = 0;
    this.y = 0;
    this.width = props.width ?? 100;
    this.height = props.height ?? 100;
    this.visible = true;
    this._fills = freezePaints(props.fills || []);
    this._strokes = Object.freeze([]);
    this.strokeWeight = 1;
    this.cornerRadius = 0;
    this._fillStyleId = "";
    this._strokeStyleId = "";
    this._sizingH = "FIXED";
    this._sizingV = "FIXED";
    this._pluginData = new Map();
    this._refs = null;
    mock.nodes.set(this.id, this);
  }

  // Only layers inside a main component can be bound to its properties
  get componentPropertyReferences() { return this._refs; }
  set componentPropertyReferences(value) {
    let owner = this.parent;
    while (owner && owner.type !== "COMPONENT") owner = owner.parent;
    if (!owner) throw new Error("componentPropertyReferences can only be set on nodes inside a component");
    for (const [field, key] of Object.entries(value || {})) {
      if (!["visible", "characters", "mainComponent"].includes(field)) throw new Error(`Invalid reference field ${field}`);
      if (!(key in (owner._definitions || {}))) throw new Error(`Component property '${key}' does not exist`);
    }
    this._refs = value && Object.keys(value).length ? { ...value } : null;
  }

  getPluginData(key) { return this._pluginData.get(key) ?? ""; }
  setPluginData(key, value) {
    if (typeof value !== "string") throw new Error("setPluginData value must be a string");
    if (value === "") this._pluginData.delete(key);
    else this._pluginData.set(key, value);
  }

  get fills() { return this._fills; }
  set fills(value) { this._fills = freezePaints(value); }
  get strokes() { return this._strokes; }
  set strokes(value) { this._strokes = freezePaints(value); }

  get fillStyleId() { return this._fillStyleId; }
  set fillStyleId(_) { throw dynamicPageError("fillStyleId setter"); }
  async setFillStyleIdAsync(id) { this._fillStyleId = id; }
  get strokeStyleId() { return this._strokeStyleId; }
  set strokeStyleId(_) { throw dynamicPageError("strokeStyleId setter"); }
  async setStrokeStyleIdAsync(id) { this._strokeStyleId = id; }
  get boundVariables() { return {}; }

  _isAutoLayout() { return false; }

  resize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0.01 || height < 0.01) {
      throw new Error(`Invalid size ${width}x${height}`);
    }
    if (this._mock.hooks.onResize) this._mock.hooks.onResize(this, width, height);
    this.width = width;
    this.height = height;
    if (this._isAutoLayout()) {
      this._sizingH = "FIXED";
      this._sizingV = "FIXED";
    }
  }

  get layoutSizingHorizontal() { return this._sizingH; }
  set layoutSizingHorizontal(value) { this._sizingH = this._checkSizing(value); }
  get layoutSizingVertical() { return this._sizingV; }
  set layoutSizingVertical(value) { this._sizingV = this._checkSizing(value); }

  _checkSizing(value) {
    if (!["FIXED", "HUG", "FILL"].includes(value)) throw new Error(`Invalid layout sizing ${value}`);
    if (value === "HUG" && !(this._isAutoLayout() || this.type === "TEXT")) {
      throw new Error("HUG can only be set on auto-layout frames and text nodes");
    }
    if (value === "FILL" && !(this.parent && this.parent._isAutoLayout())) {
      throw new Error("FILL can only be set on children of auto-layout frames");
    }
    return value;
  }

  remove() {
    if (this.parent) this.parent._detach(this);
    this.removed = true;
  }
}

class MockText extends MockNode {
  constructor(mock, props = {}) {
    super(mock, "TEXT", props);
    this._fontName = props.fontName || { family: "Inter", style: "Regular" };
    this._characters = props.characters ?? "";
    this._fontSize = props.fontSize ?? 12;
    this._propRef = props.propRef;
    this.textAlignHorizontal = "LEFT";
    this.textAutoResize = "WIDTH_AND_HEIGHT";
    this.hasMissingFont = false;
    this._textStyleId = "";
    this.lineHeight = { unit: "AUTO" };
  }

  // Like Figma: a Text Style drives font, size and line height; editing one of them detaches it
  get textStyleId() { return this._textStyleId; }
  set textStyleId(_) { throw dynamicPageError("textStyleId setter"); }
  async setTextStyleIdAsync(id) {
    if (id === "") {
      this._textStyleId = "";
      return;
    }
    const style = this._mock.textStyles.find(st => st.id === id);
    if (!style) throw new Error(`Style '${id}' does not exist`);
    this._assertFontLoaded(style.fontName);
    this._fontName = { ...style.fontName };
    this._fontSize = style.fontSize;
    this.lineHeight = { ...style.lineHeight };
    this._textStyleId = id;
  }

  _assertFontLoaded(font = this._fontName) {
    if (!this._mock.loadedFonts.has(`${font.family}::${font.style}`)) {
      throw new Error(`Cannot write to node with unloaded font "${font.family} ${font.style}"`);
    }
  }

  get fontName() { return this._fontName; }
  set fontName(value) {
    this._assertFontLoaded(value);
    this._fontName = { ...value };
    this._textStyleId = "";
  }
  get fontSize() { return this._fontSize; }
  set fontSize(value) {
    this._assertFontLoaded();
    if (!(value > 0)) throw new Error(`Invalid font size ${value}`);
    this._fontSize = value;
    this._textStyleId = "";
  }
  get characters() { return this._characters; }
  set characters(value) {
    this._assertFontLoaded();
    if (typeof value !== "string") throw new Error("characters must be a string");
    this._characters = value;
  }
  getRangeAllFontNames() { return [this._fontName]; }
}

class MockContainer extends MockNode {
  constructor(mock, type, props = {}) {
    super(mock, type, props);
    this._children = [];
  }

  _assertLoaded() {}

  get children() {
    this._assertLoaded();
    return Object.freeze(this._children.slice());
  }

  _attach(child) {
    if (child === this) throw new Error("Cannot append a node to itself");
    if (child.parent) child.parent._detach(child);
    this._children.push(child);
    child.parent = this;
  }

  appendChild(child) {
    if (this.type === "INSTANCE") throw new Error("Cannot append children to an instance");
    this._attach(child);
  }

  insertChild(index, child) {
    if (this.type === "INSTANCE") throw new Error("Cannot insert children into an instance");
    if (child.parent) child.parent._detach(child);
    this._children.splice(Math.max(0, Math.min(index, this._children.length)), 0, child);
    child.parent = this;
  }

  _detach(child) {
    const index = this._children.indexOf(child);
    if (index >= 0) this._children.splice(index, 1);
    child.parent = null;
  }

  findAll(callback = () => true) {
    this._assertLoaded();
    const found = [];
    const walk = node => {
      for (const child of node._children || []) {
        if (callback(child)) found.push(child);
        if (child._children) walk(child);
      }
    };
    walk(this);
    return found;
  }

  findOne(callback) {
    return this.findAll(callback)[0] || null;
  }

  findChild(callback) {
    this._assertLoaded();
    return this._children.find(callback) || null;
  }

  findChildren(callback = () => true) {
    this._assertLoaded();
    return this._children.filter(callback);
  }

  findAllWithCriteria({ types }) {
    return this.findAll(node => types.includes(node.type));
  }

  resizeWithoutConstraints(width, height) {
    if (this.type !== "SECTION") throw new Error("resizeWithoutConstraints is only mocked for sections");
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0.01 || height < 0.01) throw new Error(`Invalid size ${width}x${height}`);
    this.width = width;
    this.height = height;
  }
}

class MockFrame extends MockContainer {
  constructor(mock, type, props = {}) {
    super(mock, type, props);
    this._layoutMode = props.layoutMode || "NONE";
    this.paddingTop = 0;
    this.paddingRight = 0;
    this.paddingBottom = 0;
    this.paddingLeft = 0;
    this._itemSpacing = 0;
    this._primaryAlign = "MIN";
    this._counterAlign = "MIN";
    this.clipsContent = true;
    this.topLeftRadius = 0;
    this.topRightRadius = 0;
    this.bottomRightRadius = 0;
    this.bottomLeftRadius = 0;
    this._positioning = "AUTO";
    this.key = props.key;
    this._definitions = props.definitions;
    this._variantProperties = props.variantProperties;
  }

  _isAutoLayout() { return this._layoutMode !== "NONE"; }

  // Like Figma: one number while the four corners agree, figma.mixed otherwise
  get cornerRadius() {
    const radii = [this.topLeftRadius, this.topRightRadius, this.bottomRightRadius, this.bottomLeftRadius];
    return radii.every(v => v === radii[0]) ? radii[0] : MIXED;
  }
  set cornerRadius(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`Invalid cornerRadius ${String(value)}`);
    this.topLeftRadius = this.topRightRadius = this.bottomRightRadius = this.bottomLeftRadius = value;
  }

  get layoutPositioning() { return this._positioning; }
  set layoutPositioning(value) {
    if (!["AUTO", "ABSOLUTE"].includes(value)) throw new Error(`Invalid layoutPositioning ${value}`);
    if (value === "ABSOLUTE" && !(this.parent && this.parent._isAutoLayout && this.parent._isAutoLayout())) {
      throw new Error("ABSOLUTE positioning requires an auto-layout parent");
    }
    this._positioning = value;
  }

  get layoutMode() { return this._layoutMode; }
  set layoutMode(value) {
    if (!["NONE", "HORIZONTAL", "VERTICAL"].includes(value)) throw new Error(`Invalid layoutMode ${value}`);
    this._layoutMode = value;
  }

  get itemSpacing() { return this._itemSpacing; }
  set itemSpacing(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid itemSpacing ${value}`);
    this._itemSpacing = value;
  }

  get primaryAxisAlignItems() { return this._primaryAlign; }
  set primaryAxisAlignItems(value) {
    if (!PRIMARY_ALIGN.includes(value)) throw new Error(`Invalid primaryAxisAlignItems ${value}`);
    this._primaryAlign = value;
  }

  get counterAxisAlignItems() { return this._counterAlign; }
  set counterAxisAlignItems(value) {
    if (!COUNTER_ALIGN.includes(value)) throw new Error(`Invalid counterAxisAlignItems ${value}`);
    if (value === "BASELINE" && this._layoutMode !== "HORIZONTAL") throw new Error("BASELINE alignment requires horizontal auto layout");
    this._counterAlign = value;
  }

  _axisSizing(primary) {
    const horizontal = (this._layoutMode === "HORIZONTAL") === primary;
    return horizontal ? "_sizingH" : "_sizingV";
  }
  get primaryAxisSizingMode() { return this[this._axisSizing(true)] === "HUG" ? "AUTO" : "FIXED"; }
  set primaryAxisSizingMode(value) {
    if (!this._isAutoLayout()) throw new Error("primaryAxisSizingMode requires auto layout");
    this[this._axisSizing(true)] = value === "AUTO" ? "HUG" : "FIXED";
  }
  get counterAxisSizingMode() { return this[this._axisSizing(false)] === "HUG" ? "AUTO" : "FIXED"; }
  set counterAxisSizingMode(value) {
    if (!this._isAutoLayout()) throw new Error("counterAxisSizingMode requires auto layout");
    this[this._axisSizing(false)] = value === "AUTO" ? "HUG" : "FIXED";
  }

  // --- Components ---
  get defaultVariant() { return this.type === "COMPONENT_SET" ? this._children[0] : undefined; }
  get variantProperties() {
    if (this.type !== "COMPONENT" || !this.parent || this.parent.type !== "COMPONENT_SET") return null;
    if (this.parent._hasErrors) throw new Error("in get_variantProperties: Component set for node has existing errors");
    return this._variantProperties;
  }
  get componentPropertyDefinitions() {
    if (this._hasErrors) throw new Error("in get_componentPropertyDefinitions: Component set has existing errors");
    if (this.type === "COMPONENT" && this.parent && this.parent.type === "COMPONENT_SET") {
      throw new Error("Can only get definitions of a component set or non-variant component");
    }
    if (this.type !== "COMPONENT" && this.type !== "COMPONENT_SET") throw new Error("Not a component");
    return this._definitions || {};
  }

  async exportAsync(settings = {}) {
    if (settings.format !== "PNG") throw new Error(`Unsupported export format ${settings.format}`);
    const scale = settings.constraint && settings.constraint.type === "SCALE" ? settings.constraint.value : 1;
    // Stand-in bytes: PNG signature, then one byte per exported pixel (so big screens produce big images)
    const size = Math.max(8, Math.round(this.width * this.height * scale * scale));
    const bytes = new Uint8Array(size);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return bytes;
  }

  _assertPropertyOwner() {
    if (this.type === "COMPONENT" && this.parent && this.parent.type === "COMPONENT_SET") throw new Error("Add properties on the component set");
    if (this.type !== "COMPONENT" && this.type !== "COMPONENT_SET") throw new Error("Not a component");
    this._definitions = this._definitions || {};
  }
  addComponentProperty(name, type, defaultValue) {
    this._assertPropertyOwner();
    if (type === "BOOLEAN" && typeof defaultValue !== "boolean") throw new Error("BOOLEAN property needs a boolean default");
    const key = `${name}#${this._mock.nextId()}`;
    this._definitions[key] = { type, defaultValue };
    return key;
  }
  editComponentProperty(key, value) {
    this._assertPropertyOwner();
    if (!this._definitions[key]) throw new Error(`Component property '${key}' does not exist`);
    this._definitions[key] = { ...this._definitions[key], ...(value.defaultValue !== undefined ? { defaultValue: value.defaultValue } : {}) };
    return key;
  }
  deleteComponentProperty(key) {
    this._assertPropertyOwner();
    if (!this._definitions[key]) throw new Error(`Component property '${key}' does not exist`);
    delete this._definitions[key];
    walkTree(this, node => { if (node._refs && node._refs.visible === key) node._refs = null; });
  }
  async getInstancesAsync() {
    if (this.type !== "COMPONENT") throw new Error("getInstancesAsync can only be called on a COMPONENT");
    return this._mock.instances.filter(i => i._mainComponent === this && !i.removed);
  }

  createInstance() {
    if (this.type !== "COMPONENT") throw new Error("createInstance can only be called on a COMPONENT");
    const instance = new MockFrame(this._mock, "INSTANCE", { name: this.name, width: this.width, height: this.height, layoutMode: this._layoutMode, fills: this._fills });
    instance._mainComponent = this;
    instance._props = this._mock.instancePropsFor(this);
    for (const child of this._children) instance._attach(cloneNode(this._mock, child));
    this._mock.instances.push(instance);
    this._mock.currentPage._attach(instance);
    return instance;
  }

  // --- Instances ---
  get mainComponent() { throw dynamicPageError("mainComponent getter"); }
  async getMainComponentAsync() { return this._mainComponent; }

  get componentProperties() {
    if (this.type !== "INSTANCE") throw new Error("componentProperties is only available on instances");
    const result = {};
    for (const [key, prop] of Object.entries(this._props)) result[key] = { type: prop.type, value: prop.value };
    return result;
  }

  setProperties(properties) {
    if (this.type !== "INSTANCE") throw new Error("setProperties is only available on instances");
    for (const [key, value] of Object.entries(properties)) {
      const prop = this._props[key];
      if (!prop) throw new Error(`Could not find a component property with name: '${key}'`);
      if (prop.type === "BOOLEAN" && typeof value !== "boolean") throw new Error(`Property '${key}' expects a boolean`);
      if (prop.type === "TEXT") {
        if (typeof value !== "string") throw new Error(`Property '${key}' expects a string`);
        for (const text of this.findAll(n => n.type === "TEXT" && n._propRef === key)) text._assertFontLoaded();
      }
      if (prop.type === "VARIANT" && !prop.options.includes(value)) throw new Error(`Invalid value '${value}' for variant property '${key}'`);
      if (prop.type === "INSTANCE_SWAP") {
        const target = this._mock.nodes.get(value);
        if (!target || target.type !== "COMPONENT") throw new Error(`Invalid component id '${value}' for '${key}'`);
      }
    }
    for (const [key, value] of Object.entries(properties)) {
      this._props[key].value = value;
      if (this._props[key].type === "TEXT") {
        for (const text of this.findAll(n => n.type === "TEXT" && n._propRef === key)) text._characters = value;
      }
      if (this._props[key].type === "BOOLEAN") {
        for (const layer of this.findAll(n => n._refs && n._refs.visible === key)) layer.visible = value;
      }
    }
  }

  swapComponent(component) {
    if (this.type !== "INSTANCE") throw new Error("swapComponent is only available on instances");
    if (!component || component.type !== "COMPONENT") throw new Error("swapComponent expects a COMPONENT");
    this._mainComponent = component;
    for (const child of this._children.slice()) this._detach(child);
    for (const child of component._children) this._attach(cloneNode(this._mock, child));
    this._props = this._mock.instancePropsFor(component);
  }
}

class MockPage extends MockContainer {
  constructor(mock, name) {
    super(mock, "PAGE", { name });
    this._loaded = false;
    this._selection = [];
  }

  _assertLoaded() {
    if (!this._loaded && this._mock.currentPage !== this) {
      throw new Error("Cannot access children on a page that has not been explicitly loaded. Remember to call await page.loadAsync()");
    }
  }

  async loadAsync() { this._loaded = true; }

  get selection() { return Object.freeze(this._selection.slice()); }
  set selection(nodes) {
    for (const node of nodes) if (pageOf(node) !== this) throw new Error("Selected node is not on this page");
    this._selection = Array.from(nodes);
  }
}

class MockDocument extends MockContainer {
  findAll(callback) {
    if (this._children.some(page => !page._loaded && page !== this._mock.currentPage)) {
      throw new Error("Call figma.loadAllPagesAsync() before searching the whole document");
    }
    return super.findAll(callback);
  }
}

function cloneNode(mock, source) {
  let copy;
  if (source.type === "TEXT") {
    copy = new MockText(mock, { name: source.name, characters: source._characters, fontName: source._fontName, propRef: source._propRef, fills: source._fills });
  } else if (source instanceof MockFrame) {
    copy = new MockFrame(mock, source.type === "COMPONENT" ? "FRAME" : source.type, { name: source.name, width: source.width, height: source.height, layoutMode: source._layoutMode, fills: source._fills });
    if (source.type === "INSTANCE") {
      copy._mainComponent = source._mainComponent;
      copy._props = mock.instancePropsFor(source._mainComponent);
    }
    for (const child of source._children) copy._attach(cloneNode(mock, child));
  } else {
    copy = new MockNode(mock, source.type, { name: source.name, width: source.width, height: source.height, fills: source._fills });
  }
  copy.visible = source.visible;
  copy._refs = source._refs ? { ...source._refs } : null;
  return copy;
}

function walkTree(node, visit) {
  visit(node);
  for (const child of node._children || []) walkTree(child, visit);
}

const hex = value => {
  const n = parseInt(value.replace("#", ""), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
};

export function createFigmaMock(options = {}) {
  let counter = 1;
  const mock = {
    nodes: new Map(),
    loadedFonts: new Set(),
    availableFonts: new Set(options.fonts || ["Inter::Regular", "Inter::Medium", "Inter::Semi Bold", "Inter::Bold"]),
    messages: [],
    hooks: {},
    variables: [],
    collections: [],
    paintStyles: [],
    remotePaintStyles: [],
    textStyles: [],
    libraryComponents: new Map(),
    instances: [],
    nextId: () => `${900 + counter}:${counter++}`
  };

  mock.instancePropsFor = component => {
    const owner = component.parent && component.parent.type === "COMPONENT_SET" ? component.parent : component;
    const props = {};
    for (const [key, def] of Object.entries(owner._definitions || {})) {
      props[key] = def.type === "VARIANT"
        ? { type: "VARIANT", value: (component._variantProperties || {})[key] ?? def.defaultValue, options: def.variantOptions }
        : { type: def.type, value: def.defaultValue };
    }
    return props;
  };

  const root = new MockDocument(mock, "DOCUMENT", { id: "0:0", name: options.fileName || "Mock Design System" });
  const firstPage = new MockPage(mock, "Page 1");
  firstPage._loaded = true;
  root._attach(firstPage);
  mock.root = root;
  mock.currentPage = firstPage;

  mock.figma = {
    mixed: MIXED,
    root,
    get currentPage() { return mock.currentPage; },
    set currentPage(_) { throw dynamicPageError("figma.currentPage setter"); },
    async setCurrentPageAsync(page) {
      page._loaded = true;
      mock.currentPage = page;
    },
    async loadAllPagesAsync() { for (const page of root._children) page._loaded = true; },
    getNodeById() { throw dynamicPageError("figma.getNodeById"); },
    base64Encode(bytes) {
      if (!(bytes instanceof Uint8Array)) throw new Error("base64Encode expects a Uint8Array");
      return Buffer.from(bytes).toString("base64");
    },
    async getNodeByIdAsync(id) {
      const node = mock.nodes.get(id);
      return node && !node.removed ? node : null;
    },
    getLocalPaintStyles() { throw dynamicPageError("figma.getLocalPaintStyles"); },
    async getLocalPaintStylesAsync() { return mock.paintStyles.slice(); },
    getLocalTextStyles() { throw dynamicPageError("figma.getLocalTextStyles"); },
    async getLocalTextStylesAsync() { return mock.textStyles.filter(st => !st._remote); },
    getStyleById() { throw dynamicPageError("figma.getStyleById"); },
    async getStyleByIdAsync(id) { return mock.textStyles.find(st => st.id === id) || mock.paintStyles.concat(mock.remotePaintStyles).find(st => st.id === id) || null; },
    async importStyleByKeyAsync(key) {
      const style = mock.textStyles.find(st => st.key === key) || mock.remotePaintStyles.find(st => st.key === key);
      if (!style) throw new Error(`Failed to import style with key "${key}"`);
      return style;
    },
    variables: {
      getLocalVariables() { throw dynamicPageError("figma.variables.getLocalVariables"); },
      async getLocalVariablesAsync(type) { return mock.variables.filter(v => !type || v.resolvedType === type); },
      getLocalVariableCollections() { throw dynamicPageError("figma.variables.getLocalVariableCollections"); },
      async getLocalVariableCollectionsAsync() { return mock.collections.slice(); },
      async getVariableByIdAsync(id) { return mock.variables.find(v => v.id === id) || null; },
      setBoundVariableForPaint(paint, field, variable) {
        if (field !== "color") throw new Error(`Unsupported field ${field}`);
        return { ...paint, boundVariables: { color: { type: "VARIABLE_ALIAS", id: variable.id } } };
      }
    },
    async importComponentByKeyAsync(key) {
      const component = mock.libraryComponents.get(key);
      if (!component) throw new Error(`Failed to import component with key "${key}"`);
      return component;
    },
    async importComponentSetByKeyAsync(key) {
      throw new Error(`Failed to import component set with key "${key}"`);
    },
    createFrame() {
      const frame = new MockFrame(mock, "FRAME", { name: "Frame" });
      mock.currentPage._attach(frame);
      return frame;
    },
    createSection() {
      const section = new MockContainer(mock, "SECTION", { name: "Section" });
      mock.currentPage._attach(section);
      return section;
    },
    createComponent() {
      const component = new MockFrame(mock, "COMPONENT", { name: "Component", key: `local-key-${counter}`, definitions: {} });
      mock.currentPage._attach(component);
      return component;
    },
    // Like Figma: a new node (new id) in the same place, with the same children; the old one is removed
    createComponentFromNode(node) {
      if (!(node instanceof MockFrame) || node.type !== "FRAME") throw new Error("createComponentFromNode expects a FRAME");
      const component = new MockFrame(mock, "COMPONENT", { name: node.name, width: node.width, height: node.height, layoutMode: node._layoutMode, fills: node._fills, key: `local-key-${counter}`, definitions: {} });
      for (const prop of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "_itemSpacing", "_primaryAlign", "_counterAlign", "clipsContent", "cornerRadius", "_sizingH", "_sizingV", "x", "y"]) component[prop] = node[prop];
      const parent = node.parent;
      const index = parent ? parent._children.indexOf(node) : -1;
      for (const child of node._children.slice()) component._attach(child);
      if (parent) parent.insertChild(index, component);
      node.remove();
      return component;
    },
    async listAvailableFontsAsync() {
      return [...mock.availableFonts].map(key => { const [family, style] = key.split("::"); return { fontName: { family, style } }; });
    },
    createTextStyle() {
      const style = { id: `S:${counter++}`, key: `style-key-${counter}`, type: "TEXT", name: "Text Style", fontName: { family: "Inter", style: "Regular" }, fontSize: 12, lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 0 } };
      mock.textStyles.push(style);
      return style;
    },
    createText() {
      const text = new MockText(mock, { name: "Text" });
      mock.currentPage._attach(text);
      return text;
    },
    createEllipse() {
      const ellipse = new MockNode(mock, "ELLIPSE", { name: "Ellipse" });
      mock.currentPage._attach(ellipse);
      return ellipse;
    },
    async loadFontAsync(font) {
      const key = `${font.family}::${font.style}`;
      if (!mock.availableFonts.has(key)) throw new Error(`The font "${font.family} ${font.style}" could not be loaded`);
      mock.loadedFonts.add(key);
    },
    viewport: { center: { x: 0, y: 0 }, scrollAndZoomIntoView() {} },
    showUI() {},
    ui: {
      // Messages cross a structured-clone boundary in Figma: keep only serializable data
      postMessage: message => mock.messages.push(JSON.parse(JSON.stringify(message))),
      onmessage: null,
      resize() {}
    },
    closePlugin() {}
  };

  // ---- Test builders ----
  mock.addPage = name => {
    const page = new MockPage(mock, name);
    root._attach(page);
    return page;
  };

  const buildChildren = (parent, spec) => {
    for (const text of spec.texts || []) {
      const node = new MockText(mock, { name: text.name || "Text", characters: text.characters ?? "", propRef: text.propRef, fontName: text.fontName });
      if (text.hidden) node.visible = false;
      parent._attach(node);
    }
    // Nested layers: { name, texts, frames } — e.g. "Header/Title" paths inside a component
    for (const frame of spec.frames || []) {
      const node = new MockFrame(mock, "FRAME", { name: frame.name, layoutMode: "HORIZONTAL" });
      buildChildren(node, frame);
      parent._attach(node);
    }
    for (const child of spec.children || []) {
      parent._attach(new MockNode(mock, child.type || "VECTOR", { name: child.name || child.type, fills: child.fills || [{ type: "SOLID", color: hex("#000000") }] }));
    }
    for (const slot of spec.slots || []) {
      const instance = slot.component.createInstance();
      instance.name = slot.name;
      parent._attach(instance);
    }
  };

  mock.addComponent = (parent, spec) => {
    const component = new MockFrame(mock, "COMPONENT", {
      name: spec.name, width: spec.width ?? 120, height: spec.height ?? 40, layoutMode: spec.layoutMode || "NONE",
      key: spec.key || `key-${counter}`, definitions: spec.definitions || {}, variantProperties: spec.variantProperties,
      fills: spec.fills
    });
    buildChildren(component, spec);
    parent._attach(component);
    return component;
  };

  mock.addComponentSet = (parent, spec) => {
    const set = new MockFrame(mock, "COMPONENT_SET", { name: spec.name, key: spec.key || `set-key-${counter}`, definitions: spec.definitions || {} });
    // A set Figma flags as broken (e.g. duplicate variant values): its property getters throw
    set._hasErrors = Boolean(spec.hasErrors);
    parent._attach(set);
    for (const variant of spec.variants) {
      const name = Object.entries(variant.variantProperties).map(([k, v]) => `${k}=${v}`).join(", ");
      const component = new MockFrame(mock, "COMPONENT", {
        name, width: variant.width ?? spec.width ?? 120, height: variant.height ?? spec.height ?? 40,
        layoutMode: variant.layoutMode || spec.layoutMode || "NONE", variantProperties: variant.variantProperties,
        key: `variant-key-${counter}`
      });
      buildChildren(component, { ...spec, ...variant });
      set._attach(component);
    }
    return set;
  };

  mock.addFrame = (parent, spec = {}) => {
    const frame = new MockFrame(mock, "FRAME", { name: spec.name || "Frame", width: spec.width, height: spec.height });
    parent._attach(frame);
    for (let i = 0; i < (spec.childCount || 0); i++) {
      frame._attach(new MockNode(mock, "RECTANGLE", { name: `Child ${i + 1}` }));
    }
    return frame;
  };

  mock.addSection = (parent, name) => {
    const section = new MockContainer(mock, "SECTION", { name });
    parent._attach(section);
    return section;
  };

  mock.addVariable = ({ name, color, aliasOf }) => {
    const variable = {
      id: `VariableID:${counter++}`,
      name,
      resolvedType: "COLOR",
      valuesByMode: { "1:0": aliasOf ? { type: "VARIABLE_ALIAS", id: aliasOf.id } : { ...hex(color), a: 1 } }
    };
    mock.variables.push(variable);
    return variable;
  };

  // Solid Paint Style; remote = a library style, only reachable by key
  mock.addPaintStyle = ({ name, color, remote = false }) => {
    const style = { id: `S:${counter++}`, key: `paint-key-${counter}`, type: "PAINT", name, paints: [{ type: "SOLID", color: hex(color), opacity: 1 }] };
    (remote ? mock.remotePaintStyles : mock.paintStyles).push(style);
    return style;
  };

  // Text style "Caption large/Medium" → Inter Medium 14/20; remote = only reachable by key (library)
  mock.addTextStyle = ({ name, family = "Inter", style = "Regular", size, lineHeight, remote = false }) => {
    const textStyle = {
      id: `S:${counter++}`, key: `style-key-${counter}`, type: "TEXT", name,
      fontName: { family, style }, fontSize: size,
      lineHeight: lineHeight ? { unit: "PIXELS", value: lineHeight } : { unit: "AUTO" },
      letterSpacing: { unit: "PERCENT", value: 0 }, _remote: remote
    };
    mock.textStyles.push(textStyle);
    return textStyle;
  };

  mock.lastMessage = type => mock.messages.filter(m => m.type === type).pop();

  return mock;
}

// Runs figma-plugin/code.js against the mock; returns a helper that sends UI messages to the plugin
export function loadPlugin(mock) {
  const context = vm.createContext({ figma: mock.figma, __html__: "<html></html>", console: QUIET_CONSOLE, setTimeout });
  vm.runInContext(fs.readFileSync(PLUGIN_SOURCE_URL, "utf8"), context, { filename: "code.js" });
  return {
    async send(message) {
      await mock.figma.ui.onmessage(message);
      return mock.messages[mock.messages.length - 1];
    },
    async assemble(payload) {
      await mock.figma.ui.onmessage({ type: "assemble-layout", payload });
      return mock.lastMessage("assemble-complete");
    }
  };
}

// Runs a generated Figma Remote MCP script against the mock and returns its result
export async function runMcpScript(mock, script) {
  const context = vm.createContext({ figma: mock.figma, console: QUIET_CONSOLE, setTimeout });
  return await vm.runInContext(script, context, { filename: "mcp-script.js" });
}

export { hex };
