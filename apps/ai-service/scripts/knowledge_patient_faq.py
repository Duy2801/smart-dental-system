"""Kiến thức bổ sung cho trợ lý bệnh nhân (câu hỏi thường gặp nhất).

Chạy `python scripts/knowledge_patient_faq.py` để ghi lại data/knowledge.jsonl:
giữ nguyên các mục cũ, thay/thêm các mục có id bên dưới.

Quy định đặt lịch/hoàn tiền lấy đúng theo backend (appointment.service.ts,
refund.service.ts, video-consultation.service.ts) — đổi quy định ở backend thì
sửa lại ở đây. Nội dung y khoa chỉ ở mức phổ thông, luôn khuyên bác sĩ khám.
"""

import json
from pathlib import Path

KB_PATH = Path(__file__).resolve().parent.parent / "data" / "knowledge.jsonl"

ENTRIES = [
    # ---------------- Quy định đặt lịch / hủy / đổi / hoàn tiền ----------------
    {
        "id": "policy-booking-limits",
        "source": "chinh-sach",
        "tags": ["đặt lịch", "giới hạn", "tối đa", "bao nhiêu lịch", "đặt nhiều lịch"],
        "text": "Quy định đặt lịch online: mỗi người khám có tối đa 3 lịch đang chờ xác nhận cùng lúc và tối đa 5 lịch trong 7 ngày. Không đặt trùng giờ với lịch khác của chính người khám, không đặt lại dịch vụ/phương pháp đang có lịch chưa hoàn tất. Đặt qua chat thực hiện cho từng người một; một tài khoản có thể đặt cho bản thân và người thân đã có hồ sơ.",
    },
    {
        "id": "policy-booking-window",
        "source": "chinh-sach",
        "tags": ["đặt trước bao lâu", "đặt lịch xa", "tháng sau", "3 tháng sau", "đặt trước tối đa", "đặt lịch trước"],
        "text": "Đặt lịch trước: phòng khám nhận đặt lịch online trong khoảng từ hôm nay đến 14 ngày tới (lịch chọn ngày hiển thị 15 ngày). Lịch xa hơn, ví dụ 1–4 tháng sau, chưa đặt online được; khách có thể đặt lại khi gần đến ngày hoặc gọi hotline để lễ tân hỗ trợ. Lịch tái khám do bác sĩ hẹn sẽ được lễ tân sắp xếp.",
    },
    {
        "id": "policy-slot-conflict",
        "source": "chinh-sach",
        "tags": ["trùng giờ", "trùng lịch", "người khác đặt", "cùng giờ", "cùng bác sĩ", "đặt trùng", "bị gì không"],
        "text": "Trùng giờ với người khác: khi hai người cùng đặt một bác sĩ ở cùng khung giờ, hệ thống khóa lịch bác sĩ lúc tạo lịch nên chỉ giữ một lịch — ai xác nhận trước thì được. Người sau nhận thông báo khung giờ đã có người đặt và chọn giờ hoặc bác sĩ khác; không có lịch trùng, không mất tiền vì chi phí thanh toán tại quầy sau khi khám. Cùng dịch vụ nhưng khác bác sĩ hoặc khác giờ vẫn đặt bình thường. Danh sách giờ trống có thể chậm vài chục giây nên đôi khi khung vừa thấy đã có người đặt.",
    },
    {
        "id": "policy-booking-status",
        "source": "chinh-sach",
        "tags": ["đang chờ xác nhận", "xác nhận lịch", "trạng thái", "đã đặt chưa", "email xác nhận", "khi nào được xác nhận"],
        "text": "Sau khi đặt online, lịch hẹn ở trạng thái Chờ xác nhận và hệ thống gửi email/thông báo đã tiếp nhận. Phòng khám xác nhận xong lịch chuyển sang Đã xác nhận. Khách xem trạng thái trong mục Đặt lịch khám trên web/app. Nên đến trước giờ hẹn 10–15 phút để làm thủ tục.",
    },
    {
        "id": "policy-reschedule",
        "source": "chinh-sach",
        "tags": ["đổi lịch", "dời lịch", "chuyển lịch", "đổi giờ", "đổi ngày", "lùi lịch"],
        "text": "Đổi lịch khám: chỉ đổi được lịch đang Chờ xác nhận hoặc Đã xác nhận, mỗi lịch đổi tối đa 1 lần và phải đổi trước giờ hẹn ít nhất 6 tiếng. Cách đổi: vào mục Đặt lịch khám, mở lịch hẹn và bấm Đổi lịch, chọn ngày giờ còn trống trong 14 ngày tới. Quá hạn hoặc đã đổi 1 lần thì gọi hotline phòng khám để được hỗ trợ. Trợ lý chat chưa đổi lịch trực tiếp được.",
    },
    {
        "id": "policy-cancel",
        "source": "chinh-sach",
        "tags": ["hủy lịch", "huỷ lịch", "không đến được", "bỏ lịch", "hủy hẹn"],
        "text": "Hủy lịch khám: lịch đang Chờ xác nhận hoặc Đã xác nhận có thể gửi yêu cầu hủy trong chi tiết lịch hẹn ở mục Đặt lịch khám; phòng khám sẽ xử lý yêu cầu. Nếu không đến được, nên hủy sớm để nhường khung giờ. Trợ lý chat chưa hủy lịch trực tiếp được.",
    },
    {
        "id": "policy-no-show",
        "source": "chinh-sach",
        "tags": ["vắng mặt", "không đến", "bị chặn", "không đặt được lịch nữa", "khóa đặt lịch"],
        "text": "Vắng mặt không báo: nếu người khám vắng mặt từ 3 lần trở lên, tài khoản tạm thời không đặt lịch online được cho người đó. Khi đó vui lòng liên hệ lễ tân/hotline để được hỗ trợ đặt lịch.",
    },
    {
        "id": "policy-late",
        "source": "chinh-sach",
        "tags": ["đến muộn", "đến trễ", "kẹt xe", "trễ hẹn"],
        "text": "Đến muộn: nên gọi hotline báo phòng khám càng sớm càng tốt để được sắp xếp; tùy lịch của bác sĩ, khách có thể được khám tiếp hoặc được hướng dẫn đổi sang khung giờ khác.",
    },
    {
        "id": "policy-payment",
        "source": "chinh-sach",
        "tags": ["thanh toán", "trả tiền", "chuyển khoản", "tiền mặt", "hóa đơn"],
        "text": "Thanh toán: chi phí khám và điều trị thanh toán tại quầy sau khi bác sĩ khám và báo giá chính thức. Giá trên web/app là giá tham khảo. Hóa đơn và lịch sử thanh toán xem trong mục Thanh toán của tài khoản.",
    },
    {
        "id": "policy-video-consult",
        "source": "chinh-sach",
        "tags": ["tư vấn video", "tư vấn online", "tư vấn trực tuyến", "gọi video", "khám online"],
        "text": "Tư vấn video trực tuyến: chọn gói và khung giờ trong mục Tư vấn, thanh toán bằng chuyển khoản quét mã QR trong vòng 15 phút, quá 15 phút chưa thanh toán thì lịch tự hủy và khung giờ được mở lại. Đến giờ, vào mục Tư vấn để vào phòng gọi video với bác sĩ. Tư vấn online giúp hỏi ý kiến ban đầu, không thay thế khám trực tiếp khi cần chụp phim hay điều trị.",
    },
    {
        "id": "policy-video-refund",
        "source": "chinh-sach",
        "tags": ["hoàn tiền", "hủy tư vấn", "trả lại tiền", "refund"],
        "text": "Hoàn tiền tư vấn video khi hủy: hủy trước giờ tư vấn hơn 24 tiếng hoàn 100% phí; từ 4 đến 24 tiếng hoàn 50%; dưới 4 tiếng không hoàn. Nếu bác sĩ không vào phòng tư vấn thì hoàn 100%. Đổi lịch tư vấn: chỉ lịch đã thanh toán, tối đa 1 lần, trước giờ tư vấn ít nhất 6 tiếng.",
    },
    # ---------------- Hướng dẫn dùng web/app ----------------
    {
        "id": "guide-how-to-book",
        "source": "huong-dan",
        "tags": ["cách đặt lịch", "đặt lịch như thế nào", "hướng dẫn đặt lịch", "đặt lịch ở đâu"],
        "text": "Cách đặt lịch: có thể đặt ngay trong khung chat này (chọn người khám, dịch vụ, phương pháp, ngày, giờ, bác sĩ rồi xác nhận) hoặc vào mục Đặt lịch khám trên web/app. Cần đăng nhập tài khoản bệnh nhân để đặt lịch.",
    },
    {
        "id": "guide-family-profile",
        "source": "huong-dan",
        "tags": ["hồ sơ người thân", "đặt cho con", "đặt cho bố mẹ", "thêm người thân", "người nhà"],
        "text": "Đặt lịch cho người thân: một tài khoản quản lý được hồ sơ của bản thân và người thân (con, bố, mẹ, người thân khác). Khi đặt lịch qua chat cho người chưa có hồ sơ, trợ lý mở form để nhập họ tên, ngày sinh, quan hệ và tạo hồ sơ. Lịch hẹn và hồ sơ khám của từng người xem trong mục Hồ sơ.",
    },
    {
        "id": "guide-records",
        "source": "huong-dan",
        "tags": ["hồ sơ bệnh án", "kết quả khám", "xem bệnh án", "lịch sử khám", "phim x-quang"],
        "text": "Xem hồ sơ khám: mục Hồ sơ trên web/app hiển thị hồ sơ khám, điều trị của bản thân và người thân thuộc tài khoản. Vì bảo mật, chỉ xem được hồ sơ thuộc tài khoản của mình.",
    },
    {
        "id": "guide-account",
        "source": "huong-dan",
        "tags": ["quên mật khẩu", "đăng nhập", "đăng ký", "tài khoản", "xác thực email", "không đăng nhập được"],
        "text": "Tài khoản: đăng ký bằng email hoặc đăng nhập bằng Google. Sau khi đăng ký cần xác thực email. Quên mật khẩu: bấm Quên mật khẩu ở trang đăng nhập và làm theo email hướng dẫn. Vẫn không đăng nhập được thì liên hệ hotline phòng khám.",
    },
    {
        "id": "guide-promotion",
        "source": "huong-dan",
        "tags": ["khuyến mãi", "ưu đãi", "mã giảm giá", "giảm giá", "voucher"],
        "text": "Ưu đãi: các chương trình khuyến mãi đang áp dụng hiển thị ở mục Ưu đãi và kèm theo giá dịch vụ. Mã khuyến mãi hợp lệ được tự động áp dụng khi đặt lịch dịch vụ tương ứng. Chỉ những ưu đãi có trên hệ thống mới được áp dụng.",
    },
    {
        "id": "guide-what-to-bring",
        "source": "huong-dan",
        "tags": ["cần mang gì", "chuẩn bị", "đi khám lần đầu", "giấy tờ"],
        "text": "Chuẩn bị khi đi khám: mang giấy tờ tùy thân, phim X-quang hoặc kết quả khám cũ (nếu có), danh sách thuốc đang dùng; báo cho bác sĩ nếu có dị ứng thuốc, đang mang thai, đang dùng thuốc chống đông hoặc có bệnh tim mạch, tiểu đường. Trẻ nhỏ nên có người lớn đi cùng.",
    },
    # ---------------- Kiến thức nha khoa thường gặp ----------------
    {
        "id": "faq-toothache",
        "source": "faq",
        "tags": ["đau răng", "nhức răng", "răng đau", "đau nhức", "đau về đêm"],
        "text": "Đau răng thường do sâu răng sâu tới tủy, viêm tủy, viêm nướu hoặc răng khôn mọc lệch. Trong lúc chờ khám: vệ sinh nhẹ nhàng, tránh đồ quá nóng/lạnh/ngọt, không tự dùng kháng sinh. Đau dữ dội không giảm, sưng mặt hoặc sốt thì nên đến khám sớm. Cần bác sĩ khám và có thể chụp phim để biết nguyên nhân.",
    },
    {
        "id": "faq-sensitivity",
        "source": "faq",
        "tags": ["ê buốt", "ê răng", "buốt răng", "uống lạnh", "răng nhạy cảm"],
        "text": "Ê buốt răng khi ăn uống nóng lạnh thường do mòn men răng, tụt nướu, sâu răng hoặc sau tẩy trắng. Có thể dùng kem đánh răng cho răng nhạy cảm, chải răng nhẹ bằng bàn chải lông mềm. Ê buốt kéo dài hoặc ngày càng nặng nên đi khám để kiểm tra sâu răng hoặc viêm tủy.",
    },
    {
        "id": "faq-gum-bleeding",
        "source": "faq",
        "tags": ["chảy máu chân răng", "chảy máu nướu", "viêm nướu", "sưng nướu", "nha chu"],
        "text": "Chảy máu chân răng khi đánh răng thường là dấu hiệu viêm nướu do cao răng và mảng bám. Nên cạo vôi răng, chải răng đúng cách 2 lần/ngày, dùng chỉ nha khoa. Nếu nướu sưng đỏ, tụt nướu, răng lung lay thì có thể đã viêm nha chu, cần bác sĩ khám.",
    },
    {
        "id": "faq-bad-breath",
        "source": "faq",
        "tags": ["hôi miệng", "hơi thở có mùi", "miệng có mùi"],
        "text": "Hôi miệng thường do mảng bám, cao răng, sâu răng, viêm nướu hoặc vệ sinh lưỡi chưa kỹ. Nên chải răng và làm sạch lưỡi, dùng chỉ nha khoa, cạo vôi định kỳ. Hôi miệng kéo dài nên khám để tìm nguyên nhân tại răng miệng.",
    },
    {
        "id": "faq-cavity",
        "source": "faq",
        "tags": ["sâu răng", "lỗ sâu", "răng bị đen", "trám răng", "hàn răng"],
        "text": "Sâu răng giai đoạn sớm thường được trám (hàn) để ngăn sâu lan; sâu tới tủy có thể cần điều trị tủy rồi trám hoặc bọc sứ. Sâu càng sớm điều trị càng đơn giản và ít tốn kém. Bác sĩ cần khám để đánh giá mức độ sâu.",
    },
    {
        "id": "faq-loose-tooth",
        "source": "faq",
        "tags": ["răng lung lay", "răng bị lỏng", "lung lay"],
        "text": "Răng vĩnh viễn lung lay ở người lớn có thể do viêm nha chu, chấn thương hoặc tiêu xương, nên đi khám sớm để giữ răng. Ở trẻ em, răng sữa lung lay khi đến tuổi thay là bình thường; nếu răng vĩnh viễn đã mọc mà răng sữa chưa rụng thì nên đưa bé đi nhổ.",
    },
    {
        "id": "faq-broken-tooth",
        "source": "faq",
        "tags": ["gãy răng", "mẻ răng", "rơi răng", "va đập", "chấn thương răng"],
        "text": "Răng bị gãy, mẻ hoặc rơi do va đập: giữ phần răng rơi ở chỗ chân răng sạch, ngâm trong sữa tươi hoặc nước muối sinh lý, không chà rửa chân răng, và đến phòng khám càng sớm càng tốt (tốt nhất trong vòng 1 giờ). Chảy máu nhiều hoặc chấn thương vùng mặt thì đến cơ sở cấp cứu.",
    },
    {
        "id": "faq-grinding",
        "source": "faq",
        "tags": ["nghiến răng", "nghiến răng khi ngủ", "mòn răng"],
        "text": "Nghiến răng khi ngủ có thể làm mòn răng, ê buốt và mỏi hàm. Bác sĩ có thể khám và tư vấn máng chống nghiến. Giảm căng thẳng, hạn chế cà phê buổi tối cũng giúp cải thiện.",
    },
    {
        "id": "faq-whitening",
        "source": "faq",
        "tags": ["tẩy trắng", "làm trắng răng", "răng ố vàng", "răng xỉn màu"],
        "text": "Tẩy trắng răng an toàn khi được bác sĩ khám trước và thực hiện đúng chỉ định; có thể ê buốt nhẹ vài ngày sau tẩy. Sau tẩy trắng nên hạn chế đồ ăn uống đậm màu (cà phê, trà, nước ngọt có màu) và thuốc lá trong khoảng 48 giờ đầu. Răng sâu hoặc viêm nướu cần điều trị trước khi tẩy.",
    },
    {
        "id": "faq-crown-vs-veneer",
        "source": "faq",
        "tags": ["bọc sứ", "dán sứ", "veneer", "răng sứ", "mặt dán"],
        "text": "Bọc răng sứ: mài răng và chụp mão sứ lên toàn bộ thân răng, phù hợp răng vỡ lớn, đã điều trị tủy hoặc lệch màu nhiều. Dán sứ veneer: mài rất ít mặt ngoài răng, chủ yếu để thẩm mỹ răng trước. Bác sĩ sẽ khám để tư vấn phương án phù hợp.",
    },
    {
        "id": "faq-braces",
        "source": "faq",
        "tags": ["niềng răng", "chỉnh nha", "răng hô", "răng móm", "răng khấp khểnh", "niềng mấy tuổi"],
        "text": "Niềng răng giúp chỉnh răng hô, móm, thưa, khấp khểnh. Thời gian thường 1,5–2,5 năm tùy mức độ. Độ tuổi thuận lợi thường từ khoảng 12–16 tuổi nhưng người lớn vẫn niềng được. Trong thời gian niềng cần tái khám định kỳ và vệ sinh kỹ quanh mắc cài/khay.",
    },
    {
        "id": "faq-pain-fear",
        "source": "faq",
        "tags": ["có đau không", "sợ đau", "sợ nha sĩ", "gây tê", "nhổ răng có đau"],
        "text": "Các thủ thuật như nhổ răng, điều trị tủy, trám sâu đều được gây tê tại chỗ nên thường chỉ cảm giác ê nhẹ. Sau khi hết thuốc tê có thể đau âm ỉ vài ngày tùy thủ thuật. Nếu lo lắng, khách cứ báo bác sĩ để được giải thích và làm chậm, nhẹ nhàng hơn.",
    },
    {
        "id": "faq-xray",
        "source": "faq",
        "tags": ["chụp x-quang", "chụp phim", "x quang có hại", "phim toàn cảnh", "ct"],
        "text": "Chụp phim X-quang nha khoa dùng liều tia rất thấp, giúp bác sĩ thấy chân răng, xương hàm, răng khôn mọc ngầm. Phụ nữ mang thai cần báo trước để bác sĩ cân nhắc có chụp hay không.",
    },
    {
        "id": "faq-pregnancy",
        "source": "faq",
        "tags": ["mang thai", "bầu", "có thai", "cho con bú"],
        "text": "Phụ nữ mang thai vẫn nên khám răng và vệ sinh răng miệng tốt vì dễ bị viêm nướu. Thời điểm thuận lợi cho các điều trị cần thiết thường là 3 tháng giữa thai kỳ. Luôn báo bác sĩ việc đang mang thai hoặc cho con bú để được chọn thủ thuật và thuốc phù hợp.",
    },
    {
        "id": "faq-kids-first-visit",
        "source": "faq",
        "tags": ["trẻ em", "bé mấy tuổi", "khám răng cho bé", "răng sữa", "thay răng", "mọc răng"],
        "text": "Trẻ nên được khám răng lần đầu khi mọc chiếc răng đầu tiên hoặc khoảng 1 tuổi, sau đó khám định kỳ 6 tháng. Răng sữa bắt đầu thay khoảng 6–7 tuổi. Nên chải răng cho bé 2 lần/ngày với lượng kem có fluoride phù hợp lứa tuổi, hạn chế bú bình ban đêm và đồ ngọt.",
    },
    {
        "id": "faq-checkup",
        "source": "faq",
        "tags": ["khám định kỳ", "bao lâu khám một lần", "kiểm tra răng", "khám tổng quát"],
        "text": "Nên khám răng định kỳ khoảng 6 tháng một lần, kết hợp cạo vôi nếu có cao răng, để phát hiện sớm sâu răng, viêm nướu. Người đang niềng răng, có bệnh nha chu hoặc nhiều răng phục hình có thể cần tái khám thường xuyên hơn theo hẹn của bác sĩ.",
    },
    {
        "id": "faq-brushing",
        "source": "faq",
        "tags": ["đánh răng", "chải răng", "chỉ nha khoa", "nước súc miệng", "vệ sinh răng miệng", "bàn chải"],
        "text": "Vệ sinh răng miệng đúng cách: chải răng 2 lần/ngày, mỗi lần khoảng 2 phút bằng bàn chải lông mềm và kem có fluoride; dùng chỉ nha khoa hoặc tăm nước làm sạch kẽ răng mỗi ngày; thay bàn chải 3 tháng/lần; hạn chế đồ ngọt và nước có ga.",
    },
    {
        "id": "faq-mouth-ulcer",
        "source": "faq",
        "tags": ["nhiệt miệng", "loét miệng", "lở miệng", "nổi mụn trong miệng"],
        "text": "Nhiệt miệng (loét áp-tơ) thường tự lành sau 7–14 ngày; nên giữ vệ sinh, tránh đồ cay nóng, có thể súc miệng nước muối loãng. Vết loét lâu hơn 2 tuần, rất lớn hoặc tái phát liên tục nên đi khám.",
    },
    {
        "id": "faq-wisdom-when",
        "source": "faq",
        "tags": ["có nên nhổ răng khôn", "răng khôn mọc lệch", "răng khôn đau", "mọc răng khôn", "răng số 8"],
        "text": "Răng khôn (răng số 8) nên nhổ khi mọc lệch, mọc ngầm gây đau, sưng, viêm lợi trùm nhiều lần hoặc làm sâu răng bên cạnh. Răng khôn mọc thẳng, đủ chỗ, vệ sinh được thì có thể giữ. Bác sĩ cần khám và chụp phim để quyết định.",
    },
    {
        "id": "faq-missing-tooth",
        "source": "faq",
        "tags": ["mất răng", "trồng răng", "làm răng giả", "cầu răng", "hàm giả"],
        "text": "Mất răng có thể phục hồi bằng trồng Implant, cầu răng sứ hoặc hàm tháo lắp. Implant không cần mài răng bên cạnh và giúp hạn chế tiêu xương nhưng cần đủ xương và sức khỏe phù hợp. Bác sĩ sẽ khám, chụp phim để tư vấn phương án.",
    },
    # ---------------- Chăm sóc sau điều trị ----------------
    {
        "id": "care-after-filling",
        "source": "cham-soc",
        "tags": ["sau trám răng", "trám xong", "ăn uống sau trám", "hàn răng xong"],
        "text": "Sau trám răng composite: có thể ăn uống sau khi hết tê, nên tránh cắn đồ quá cứng bằng răng vừa trám trong ngày đầu. Ê nhẹ vài ngày là thường gặp; đau nhiều, vướng khi cắn hoặc miếng trám bong thì nên tái khám.",
    },
    {
        "id": "care-after-cleaning",
        "source": "cham-soc",
        "tags": ["sau cạo vôi", "cạo vôi xong", "ê sau cạo vôi"],
        "text": "Sau cạo vôi răng có thể ê nhẹ hoặc chảy chút máu nướu 1–2 ngày, sẽ tự hết. Chải răng nhẹ nhàng, hạn chế đồ quá nóng/lạnh trong ngày đầu, duy trì cạo vôi khoảng 6 tháng/lần.",
    },
    {
        "id": "care-after-root-canal",
        "source": "cham-soc",
        "tags": ["sau chữa tủy", "lấy tủy xong", "điều trị tủy xong"],
        "text": "Sau điều trị tủy: có thể đau nhẹ khi cắn vài ngày; tránh nhai đồ cứng bên răng đang chữa đến khi hoàn tất phục hồi. Răng đã chữa tủy giòn hơn nên thường được bác sĩ tư vấn bọc sứ để bảo vệ. Sưng mặt hoặc đau tăng dần thì tái khám sớm.",
    },
    {
        "id": "care-after-braces",
        "source": "cham-soc",
        "tags": ["niềng răng đau", "mới niềng", "đứt dây cung", "bung mắc cài", "chăm sóc khi niềng"],
        "text": "Khi mới niềng hoặc sau mỗi lần siết, răng thường ê đau 2–5 ngày; ăn đồ mềm, có thể dùng sáp nha khoa nếu mắc cài cọ vào má. Tránh đồ cứng, dai, dính. Bung mắc cài hoặc dây cung đâm vào má thì liên hệ phòng khám để hẹn xử lý.",
    },
    {
        "id": "care-after-implant",
        "source": "cham-soc",
        "tags": ["sau cấy implant", "trồng implant xong", "chăm sóc implant"],
        "text": "Sau cấy Implant: chườm lạnh ngày đầu, ăn mềm, không hút thuốc, không súc miệng mạnh trong 24 giờ, uống thuốc và tái khám đúng hẹn. Vệ sinh kỹ quanh Implant bằng bàn chải mềm và tăm nước giúp Implant bền lâu.",
    },
    {
        "id": "care-after-whitening",
        "source": "cham-soc",
        "tags": ["sau tẩy trắng", "kiêng gì sau tẩy trắng"],
        "text": "Sau tẩy trắng răng: trong 48 giờ đầu hạn chế cà phê, trà, rượu vang, nước ngọt có màu, đồ ăn đậm màu và thuốc lá; có thể ê buốt nhẹ vài ngày. Dùng kem đánh răng cho răng nhạy cảm nếu ê.",
    },
]


# Tag cụm từ cho các mục cũ, để câu hỏi giá ("giá niềng răng") khớp đúng bảng giá
TAG_ADDITIONS = {
    "price-general": ["giá khám", "giá cạo vôi", "giá trám răng", "giá nhổ răng"],
    "price-implant": ["giá implant", "giá trồng răng"],
    "price-crown-veneer": ["giá bọc răng sứ", "giá dán sứ"],
    "price-braces": ["niềng răng", "giá niềng răng"],
    "price-kids": ["giá nhổ răng sữa", "nha khoa trẻ em"],
}


def main() -> None:
    existing = []
    if KB_PATH.is_file():
        existing = [json.loads(line) for line in KB_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]
    for row in existing:
        extra = TAG_ADDITIONS.get(row.get("id"), [])
        row["tags"] = list(dict.fromkeys([*(row.get("tags") or []), *extra]))
    new_ids = {entry["id"] for entry in ENTRIES}
    kept = [row for row in existing if row.get("id") not in new_ids]
    rows = kept + ENTRIES
    KB_PATH.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
        encoding="utf-8",
    )
    print(f"knowledge.jsonl: {len(kept)} mục cũ + {len(ENTRIES)} mục FAQ = {len(rows)}")


if __name__ == "__main__":
    main()
