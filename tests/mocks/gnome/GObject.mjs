// Minimal GObject: registerClass only needs to return the class.
const GObject = {
  registerClass(cls) {
    return cls;
  },
};

export default GObject;
