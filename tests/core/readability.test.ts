import test from "node:test";
import assert from "node:assert/strict";
import { readability } from "../../packages/core/readability.ts";

// Shapes of degenerate OCR found in the earlier thesis OCR (design, 3a), made up here, not copied.
test("degenerate OCR is unreadable, by the way it loops", () => {
  assert.deepEqual(readability("deg ".repeat(200)), { readable: false, why: "repeated-token" });
  assert.deepEqual(readability("S " + "1 ".repeat(120)), { readable: false, why: "repeated-token" });
  const run = Array.from({ length: 80 }, (_, i) => (3.25 + i / 100).toFixed(2)).join(" ");
  assert.deepEqual(readability("D " + run), { readable: false, why: "repeated-pattern" });
  assert.deepEqual(readability("ກອງ".repeat(120)), { readable: false, why: "repeated-pattern" });
  assert.deepEqual(readability("var D = 0.0000;\n".repeat(12)), { readable: false, why: "repeated-line" });
  assert.deepEqual(readability("}\n"), { readable: false, why: "empty" });
  assert.deepEqual(readability("- 24\n\n- 22\n"), { readable: false, why: "empty" });
});

test("ordinary text in any script stays readable", () => {
  assert.equal(readability("The traditional stilt house of the Hmong is raised on posts, with a granary beside it.").readable, true);
  assert.equal(readability("ບ້ານຫາດນາແລ້ງແມ່ນຕັ້ງຢູ່ທາງທິດໃຕ້ຂອງແຂວງຫຼວງນໍ້າທາ ເຊິ່ງຫ່າງຈາກຕົວເມືອງ").readable, true);
  assert.equal(readability("徽州古城的传统民居以干栏式建筑为主，屋顶陡峭，出檐深远。").readable, true);
  // Code fences repeated around real text are not a repeated line.
  const fenced = "```\n    4.2.2. ວັດຊຽງຢືນ\n```\n```\n    ວັດຊຽງຢືນສ້າງຂຶ້ນໃນປີ 1948 ຕັ້ງຢູ່ໃນເຂດ\n```\n```\n    ບ້ານຊຽງຢືນ ເມືອງຫຼວງພະບາງ\n```\n```\n";
  assert.equal(readability(fenced).readable, true);
  // A short title page is readable.
  assert.equal(readability("Chapter 2\nThe Hmong").readable, true);
});

test("a text layer whose Lao marks have come loose from their letters is unreadable", () => {
  const loose = "\u0EC9 \u0E99\u0ECD \u0EB2\u0E9A\u0EB2\u0E81\u0EC9 \u0E82\u0EAD\u0E87\u0EA5\u0EC9\u0EAD\u0E87\u0EC1\u0EA1\u0EC8 \u0E99\u0ECD \u0EB2\u0EAD\u0EB9 ".repeat(6);
  assert.deepEqual(readability(loose), { readable: false, why: "broken-marks" });
  assert.equal(readability("ສາທາລະນະລັດປະຊາທິປະໄຕປະຊາຊົນລາວ ປະກອບດ້ວຍຫລາຍຊົນເຜົ່າ ທີ່ມີແບບແຜນໃນການດໍາລົງຊີວິດ ".repeat(6)).readable, true);
});

test("a Lao text layer with many doubled tone marks has lost its marks' places", () => {
  const body = "ສາທາລະນະລັດປະຊາທິປະໄຕປະຊາຊົນລາວ ປະກອບດ້ວຍຫລາຍຊົນເຜົ່າ ".repeat(8);
  assert.equal(readability(body).readable, true);
  assert.deepEqual(readability(body.replace(/ດ້ວຍ/gu, "ດ້້ວຍ").replace(/ເຜົ່າ/gu, "ເຜົ່້າ")), { readable: false, why: "broken-marks" });
});
