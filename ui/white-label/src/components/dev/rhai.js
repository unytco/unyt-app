// CodeMirror, copyright (c) by Marijn Haverbeke and others
// Distributed under an MIT license: https://codemirror.net/LICENSE

(function (mod) {
  // Prefer a global CodeMirror (including globalThis.CodeMirror). Avoid
  // requiring a local ../../lib/codemirror file which may not exist.
  var globalCM =
    (typeof CodeMirror !== "undefined" && CodeMirror) ||
    (typeof globalThis !== "undefined" && globalThis.CodeMirror);

  if (globalCM) {
    mod(globalCM);
  } else if (typeof define == "function" && define.amd) {
    // AMD: do not require a local path; assume the loader/environment will
    // provide a global CodeMirror when appropriate.
    define([], function () {
      mod(typeof globalThis !== "undefined" ? globalThis.CodeMirror : undefined);
    });
  } else {
    // Fallback: call factory with whatever global CodeMirror might be (or undefined)
    mod(
      typeof globalThis !== "undefined"
        ? globalThis.CodeMirror
        : typeof CodeMirror !== "undefined"
          ? CodeMirror
          : undefined
    );
  }
})(function (CodeMirror) {
  "use strict";

  // Rhai keywords, atoms, and builtins
  var keywords =
    /^(if|else|for|in|while|loop|break|continue|return|fn|let|const|import|export|private|throw|try|catch|switch|case|default|do|eval|print|type_of|is_def|this)\b/;
  var builtins =
    /^(print|debug|eval|type_of|len|push|pop|shift|unshift|clone|abs|min|max|floor|ceil|round|to_string|parse_int|parse_float|is_def)\b/;
  var atoms = /^(true|false|null)\b/;
  var number = /^(\d+(\.\d+)?([eE][+-]?\d+)?)/;
  var operator = /^[-+\/*=<>!%&|^~]+/;
  var variable = /^[a-zA-Z_][a-zA-Z0-9_]*/;

  function tokenBase(stream, state) {
    if (stream.sol() && stream.match(/^\s*\/\/.*/)) {
      return "comment";
    }
    if (stream.match(/^\/\/.*/)) {
      return "comment";
    }
    if (stream.match(/^\/\*/)) {
      state.tokenize = tokenComment;
      return state.tokenize(stream, state);
    }
    if (stream.match(/^"/)) {
      state.tokenize = tokenString;
      return "string";
    }
    if (stream.match(/^'(?:[^'\\]|\\.)'/)) {
      return "string-2";
    }
    if (stream.match(number)) {
      return "number";
    }
    if (stream.match(keywords)) {
      return "keyword";
    }
    if (stream.match(atoms)) {
      return "atom";
    }
    if (stream.match(builtins)) {
      return "builtin";
    }
    if (stream.match(operator)) {
      return "operator";
    }
    if (stream.match(variable)) {
      return "variable";
    }
    if (stream.match(/^[\{\[\(]/)) {
      state.indentLevel = (state.indentLevel || 0) + 1;
      return null;
    }
    if (stream.match(/^[\}\]\)]/)) {
      state.indentLevel = (state.indentLevel || 0) - 1;
      return null;
    }
    stream.next();
    return null;
  }

  function tokenString(stream, state) {
    var escaped = false,
      next;
    while ((next = stream.next()) != null) {
      if (next == '"' && !escaped) {
        state.tokenize = tokenBase;
        break;
      }
      escaped = !escaped && next == "\\";
    }
    return "string";
  }

  function tokenComment(stream, state) {
    var maybeEnd = false,
      ch;
    while ((ch = stream.next()) != null) {
      if (maybeEnd && ch == "/") {
        state.tokenize = tokenBase;
        break;
      }
      maybeEnd = ch == "*";
    }
    return "comment";
  }

  CodeMirror.defineMode("rhai", function (config) {
    return {
      startState: function () {
        return {
          tokenize: tokenBase,
          indentLevel: 0,
        };
      },
      token: function (stream, state) {
        if (stream.eatSpace()) return null;
        return state.tokenize(stream, state);
      },
      blockCommentStart: "/*",
      blockCommentEnd: "*/",
      lineComment: "//",
      fold: "brace",
      electricInput: /^\s*\}$/,
      indent: function (state, textAfter) {
        var level = state.indentLevel || 0;
        return level * config.indentUnit;
      },
    };
  });

  CodeMirror.defineMIME("text/x-rhai", "rhai");
  CodeMirror.defineMIME("text/rhai", "rhai");
});
