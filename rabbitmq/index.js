const amqplib = require("amqplib");
const RABBITMQ_URL = process.env.RABBITMQ_URL || "amqp://localhost";
const DeadLetter = require("../schemas/deadLetter");
const { syncStationMessage } = require("../services/station");
const {
  handleNewDeliveryMessage,
  handleCancelDeliveryMessage,
  handleShipDeliveryMessage,
} = require("../services/delivery");
const {
  handleNewStationMessage,
  handleUpdateStationMessage,
} = require("../services/station");

const handlers = {
  delivery_new: handleNewDeliveryMessage,
  delivery_cancel: handleCancelDeliveryMessage,
  delivery_ship: handleShipDeliveryMessage,
  station_new: handleNewStationMessage,
  station_update: handleUpdateStationMessage,
};

const retrySuffix = "_retry";

module.exports = async () => {
  const conn = await amqplib.connect(RABBITMQ_URL);
  const ch = await conn.createChannel();
  await ch.prefetch(1);

  let isSynced = false;

  /** @type {{queue: string, msg: amqplib.Message}[]} */
  let msgQueues = [];

  /**
   * @param {amqplib.Message} msg
   * @param {string} queue
   * @returns {Promise<void>}
   */
  const consume = async (msg, queue) => {
    try {
      if (msg.properties.headers["x-retry-count"] > 5) {
        const headers = msg.properties.headers || {};
        const xDeath = headers["x-death"] || [];

        const deadLetter = new DeadLetter({
          payload: JSON.parse(msg.content.toString()),
          messageId: msg.properties.messageId || "undefined",
          deathHistory: xDeath.map((d) => ({
            reason: d.reason,
            queue: d.queue,
            exchange: d.exchange,
            routingKeys: d["routing-keys"],
            time: new Date(d.time.value * 1000),
            count: d.count,
          })),
          errorMessage: headers["x-first-death-reason"],
        });

        await deadLetter.save();
        ch.nack(msg, false, false);
        return;
      }
      await handlers[queue](JSON.parse(msg.content.toString()));
      ch.ack(msg);
    } catch (error) {
      console.error(error);
      ch.nack(msg, false, false);
      if (error.status !== 422) {
        ch.publish("", queue + retrySuffix, msg.content, {
          persistent: true,
          headers: {
            "x-retry-count": (msg.properties.headers["x-retry-count"] || 0) + 1,
          },
        });
      }
    }
  };

  /**
   * @param {string} queue
   * @returns {Promise<void>}
   */
  const setHandler = async (queue) => {
    await ch.assertQueue(queue);
    await ch.assertQueue(queue + retrySuffix, {
      durable: true,
      deadLetterExchange: "",
      deadLetterRoutingKey: queue,
      messageTtl: 5000,
    });
    ch.consume(queue, async (msg) => {
      if (isSynced) {
        await consume(msg, queue);
      } else {
        msgQueues.push({ msg, queue });
      }
    });
  };

  /**
   * Initialization
   */
  const queue_init_station_sync = "init_station_sync";
  const queue_req_init_station_sync = "req_init_station_sync";
  await ch.assertQueue(queue_init_station_sync);
  await ch.assertQueue(queue_req_init_station_sync);
  ch.sendToQueue(queue_req_init_station_sync, Buffer.from(""), {
    persistent: true,
  });
  ch.consume(queue_init_station_sync, async (msg) => {
    if (msg) {
      await syncStationMessage(JSON.parse(msg.content.toString()));
      // sync deliveries
      isSynced = true;
      for (const msgQueue of msgQueues) {
        const { msg, queue } = msgQueue;
        await consume(msg, queue);
      }
      msgQueues = [];
      ch.ack(msg);
    }
  });
  for (const queue in handlers) {
    await setHandler(queue);
  }
};
