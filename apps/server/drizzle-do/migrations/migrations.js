import m0000 from "./0000_gray_dormammu.sql";
import m0001 from "./0001_sour_dazzler.sql";
import m0002 from "./0002_tired_whistler.sql";
import m0003 from "./0003_wet_black_bird.sql";
import m0004 from "./0004_numerous_black_crow.sql";
import journal from "./meta/_journal.json";

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
    m0003,
    m0004,
  },
};
