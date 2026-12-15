import { createLogger } from './logger.js';

const logger = createLogger('bindings');

class Bindings {
  constructor(omega) {
    this.omega = omega;
    this._context = {};
  }

  // Update bindings with new data
  update(data = {}) {
    // Merge new data with existing context
    // Whatever keys are provided will overwrite existing values
    this._context = {
      ...this._context,
      ...data
    };

    // Get the top-level keys that were updating
    const updatedKeys = Object.keys(data);

    this._updateBindings(this._context, updatedKeys);
  }

  // Get current context
  getContext() {
    return this._context;
  }

  // Clear all context
  clear() {
    this._context = {};
    this._updateBindings(this._context, null); // null = update all bindings
  }

  // Main binding update system
  _updateBindings(context, updatedKeys = null) {
    // Find all elements with data-omega-bind attribute
    const bindElements = document.querySelectorAll('[data-omega-bind]');

    /* @dev-only:start */
    {
      logger.log('Updating bindings', context, updatedKeys);
    }
    /* @dev-only:end */

    bindElements.forEach(element => {
      const bindValue = element.getAttribute('data-omega-bind');

      // Split by comma to support multiple actions
      const bindings = this._parseBindings(bindValue);

      // Execute each action, track if any were actually processed
      let anyProcessed = false;
      bindings.forEach(({ action, expression }) => {
        if (this._executeAction(element, action, expression, context, updatedKeys)) {
          anyProcessed = true;
        }
      });

      // Only remove skeleton if at least one binding was actually processed
      if (!anyProcessed) return;

      // Add bound class to trigger fade out
      element.classList.add('omega-bound');

      // Remove skeleton class after fade completes
      setTimeout(() => {
        element.classList.remove('omega-binding-skeleton');
      }, 300);
    });
  }

  // Parse binding string into separate actions
  _parseBindings(bindValue) {
    const bindings = [];

    // Split by comma, but be smart about it
    // We need to handle cases where commas might be inside expressions
    const parts = bindValue.split(',').map(p => p.trim());

    parts.forEach(part => {
      let action = '@text'; // Default action
      let expression = part;

      // Check if it starts with an action keyword
      if (part.startsWith('@')) {
        const spaceIndex = part.indexOf(' ');
        if (spaceIndex > -1) {
          action = part.slice(0, spaceIndex);
          expression = part.slice(spaceIndex + 1).trim();
        } else {
          // No space means it's just an action with no expression (like @hide)
          action = part;
          expression = '';
        }
      }

      bindings.push({ action, expression });
    });

    return bindings;
  }

  // Execute a single action on an element
  // Returns true if the action was processed, false if skipped
  _executeAction(element, action, expression, context, updatedKeys = null) {
    switch (action) {
      case '@show':
        // Show element if condition is true (or always if no condition)

        // Check if this path should be updated
        if (!this._shouldUpdatePath(expression, updatedKeys)) {
          return false;
        }

        const shouldShow = expression ? this._evaluateCondition(expression, context) : true;
        if (shouldShow) {
          element.removeAttribute('hidden');
        } else {
          element.setAttribute('hidden', '');
        }
        return true;

      case '@hide':
        // Hide element if condition is true (or always if no condition)

        // Check if this path should be updated
        if (!this._shouldUpdatePath(expression, updatedKeys)) {
          return false;
        }

        const shouldHide = expression ? this._evaluateCondition(expression, context) : true;
        if (shouldHide) {
          element.setAttribute('hidden', '');
        } else {
          element.removeAttribute('hidden');
        }
        return true;

      case '@attr':
        // Set attribute value
        // Format: @attr attributeName expression
        const attrParts = expression.split(' ');
        const attrName = attrParts[0];
        const attrExpression = attrParts.slice(1).join(' ');

        // Check if this path should be updated
        if (!this._shouldUpdatePath(attrExpression, updatedKeys)) {
          return false;
        }

        const attrValue = this._resolvePath(context, attrExpression) || '';

        if (attrValue) {
          // Block javascript: protocol on URL attributes to prevent XSS
          const URL_ATTRS = ['href', 'src', 'action', 'formaction'];
          if (URL_ATTRS.includes(attrName.toLowerCase())
            && /^\s*javascript\s*:/i.test(String(attrValue))) {
            logger.warn(`Blocked javascript: URL in @attr ${attrName}`);
            return true;
          }

          element.setAttribute(attrName, attrValue);
        } else {
          element.removeAttribute(attrName);
        }
        return true;

      case '@style':
        // Set CSS custom property or style
        // Format: @style propertyName expression
        const styleParts = expression.split(' ');
        const styleName = styleParts[0];
        const styleExpression = styleParts.slice(1).join(' ');

        // Check if this path should be updated
        if (!this._shouldUpdatePath(styleExpression, updatedKeys)) {
          return false;
        }

        const styleValue = this._resolvePath(context, styleExpression);

        if (styleValue !== null && styleValue !== undefined && styleValue !== '') {
          // If it starts with --, it's a CSS custom property
          if (styleName.startsWith('--')) {
            element.style.setProperty(styleName, styleValue);
          } else {
            // Regular style property
            element.style[styleName] = styleValue;
          }
        } else {
          // Remove the style if value is empty
          if (styleName.startsWith('--')) {
            element.style.removeProperty(styleName);
          } else {
            element.style[styleName] = '';
          }
        }
        return true;

      case '@value':
        // Set input/textarea value explicitly
        // Check if this path should be updated
        if (!this._shouldUpdatePath(expression, updatedKeys)) {
          return false;
        }

        const inputValue = this._resolvePath(context, expression) ?? '';
        element.value = inputValue;
        return true;

      case '@text':
      default:
        // Set text content (default behavior)

        // Check if this path should be updated
        if (!this._shouldUpdatePath(expression, updatedKeys)) {
          return false;
        }

        const textValue = this._resolvePath(context, expression) ?? '';
        element.textContent = textValue;
        return true;
    }
  }

  // Check if a path should be updated based on updatedKeys
  _shouldUpdatePath(path, updatedKeys) {
    // If no updatedKeys filter, always update
    if (updatedKeys === null || !path) {
      return true;
    }

    // The root key of the path the expression reads, a condition's left side included
    const rootKey = this._parseCondition(path).path.split('.')[0];

    // Only update if the root key is in updatedKeys
    return updatedKeys.includes(rootKey);
  }

  // Split a condition into the path it reads and what it asks of it: a negation
  // (`!path`), a comparison (`path >= 5`), or neither
  _parseCondition(condition) {
    const text = condition.trim();

    if (text.startsWith('!')) {
      return { path: text.slice(1).trim(), negated: true };
    }

    // Longest alternatives first: `>` before `>=` would shadow `>=` forever
    const comparison = text.match(/^(.+?)\s*(===|!==|==|!=|>=|<=|>|<)\s*(.+)$/);
    if (!comparison) {
      return { path: text };
    }

    const [, path, operator, right] = comparison;
    return { path: path.trim(), operator, right: right.trim() };
  }

  // Resolve nested object path
  _resolvePath(obj, path) {
    if (!obj || !path) return null;

    return path.split('.').reduce((current, key) => {
      return current?.[key];
    }, obj);
  }

  // Safely evaluate simple conditions
  _evaluateCondition(condition, context) {
    try {
      // Replace context references with actual values
      // Support: auth.user.field (getters included, e.g. auth.user.plan), simple comparisons

      const { path, negated, operator, right: rightValue } = this._parseCondition(condition);
      const leftValue = this._resolvePath(context, path);

      if (negated) {
        return !leftValue;
      }

      if (operator) {
        // Parse the right side (could be string, number, boolean)
        let right = rightValue;

        // Remove quotes if it's a string
        if ((right.startsWith("'") && right.endsWith("'")) ||
            (right.startsWith('"') && right.endsWith('"'))) {
          right = right.slice(1, -1);
        } else if (right === 'true') {
          right = true;
        } else if (right === 'false') {
          right = false;
        } else if (right === 'null') {
          right = null;
        } else if (!isNaN(right)) {
          right = Number(right);
        }

        // Evaluate based on operator
        switch (operator) {
          case '===': return leftValue === right;
          case '!==': return leftValue !== right;
          case '==': return leftValue == right;
          case '!=': return leftValue != right;
          case '>': return leftValue > right;
          case '<': return leftValue < right;
          case '>=': return leftValue >= right;
          case '<=': return leftValue <= right;
          default: return false;
        }
      } else {
        // Simple truthy check (e.g., "auth.user.authenticated" or "auth.user.active")
        return !!leftValue;
      }
    } catch (error) {
      console.warn('Failed to evaluate condition:', condition, error);
      return false;
    }
  }
}

export default Bindings;
