// happy-dom's cancel() leaves the rejected `finished` unhandled: capricorn86/happy-dom#2412.
const cancel = Animation.prototype.cancel;
Animation.prototype.cancel = function (this: Animation) {
  this.finished.catch(() => {});
  cancel.call(this);
};
