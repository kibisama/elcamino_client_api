const User = require("../schemas/user");
const bcrypt = require("bcrypt");
const { getStationIds } = require("./station");
const { forceLogout } = require("./auth");

/**
 * @typedef {object} UserInfo
 * @property {string} id
 * @property {string} name
 * @property {string[]} stationCodes
 */

/**
 * @param {User.User} user
 * @returns {UserInfo}
 */
const userInfo = ({ username, name, stationCodes }) => ({
  id: username,
  name,
  stationCodes,
});

/**
 * @param {string} username
 * @param {string} password
 * @param {string} name
 * @param {string[]} [stationCodes]
 * @returns {Proimse<UserInfo>}
 */
exports.createUser = async (username, password, name, stationCodes) => {
  if (!(username && password && name)) {
    throw { status: 400 };
  }
  const hash = await bcrypt.hash(password, 10);
  let stations;
  if (stationCodes instanceof Array) {
    stationCodes.sort();
    stations = await getStationIds(stationCodes);
  }
  const user = await User.create({
    username,
    password: hash,
    name,
    stations,
  });
  return userInfo(user);
};

/**
 * @param {import("mongoose").ObjectId|string} _id
 * @returns {Proimse<UserInfo>}
 */
exports.getUserInfo = async (_id) => {
  const user = await User.findById(_id);
  if (user) {
    return userInfo(user);
  } else {
    throw { status: 404 };
  }
};

/**
 * @param {string} username
 * @param {string} password
 * @returns {Promise<void>}
 */
exports.resetPassword = async (username, password) => {
  if (!(username && password)) {
    throw { status: 400 };
  }
  const updated = await User.findOneAndUpdate(
    { username },
    { $set: { password: await bcrypt.hash(password, 10) } },
  );
  if (!updated) {
    throw { status: 404 };
  }
};

/**
 * @param {string} username
 * @returns {Promise<void>}
 */
exports.deleteUser = async (username) => {
  if (!username) {
    throw { status: 400 };
  }
  const user = await User.findOne({ username });
  if (user) {
    const _id = user._id.toString();
    forceLogout(_id);
    await user.deleteOne();
  } else {
    throw { status: 404 };
  }
};

/**
 * @param {string} username
 * @returns {Promise<UserInfo[]>}
 */
exports.getAllUsers = async () => {
  const users = await User.find();
  return users.map((user) => userInfo(user));
};
