# Tủ đề trên GitHub Pages

## Đưa web lên mạng

1. Đưa nội dung repo lên nhánh **main** của một repository GitHub công khai.
2. Vào **Settings → Pages**, chọn nguồn **GitHub Actions**.
3. Chạy workflow **Quiz library**. Sau khi job Publish thành công, GitHub hiển thị địa chỉ web.

**Kho đề chung** hiển thị các file đã có trong **quiz-bank/** trên nhánh main. **Nạp đề → Mở file trên máy** và **Dán JSON** vẫn nạp đề riêng vào trình duyệt.

## Góp đề

Trên web, vào **Nạp đề → Gửi vào kho chung**. Chọn file JSON hoặc dán nội dung, đặt tên đề, chọn môn và nhập credit người gửi. File tối đa **20 MB** (20.000.000 byte) và tối đa **3.000 câu**. Hình cần nhúng trong JSON. Chia đề lớn thành nhiều file nếu cần gửi qua biểu mẫu.

Worker mở Pull Request công khai và hiện số hiệu `PR #…` sau khi gửi. Người góp đề có thể gửi mà không cần tài khoản GitHub. Sau khi bật tự xuất bản, PR của Worker được kiểm định và tự merge khi hợp lệ. Tên đề, môn và credit hiện trong kho sau khi Pages xuất bản nhánh `main`. Người gửi có thể gửi yêu cầu gỡ kèm lý do từ kho chung.

Nếu chưa cấu hình Worker, bạn vẫn có thể fork repo, tải JSON vào **quiz-bank/** và mở PR thủ công. File thêm trực tiếp trong repo được hỗ trợ tới **20 MiB**.

## Deploy Worker

1. Sao chép **wrangler.example.toml** thành **wrangler.toml**. Sửa **GITHUB_REPOSITORY** thành **OWNER/REPO** và **ALLOWED_ORIGIN** thành origin của Pages, ví dụ **https://OWNER.github.io**, không có đường dẫn repo hoặc dấu gạch cuối. Nếu dùng tên miền riêng thì dùng origin đó. Đổi **namespace_id** nếu mã mẫu đã được dùng trong tài khoản Cloudflare.
2. Tạo GitHub fine-grained PAT chỉ cho repo này với **Contents: Read and write** và **Pull requests: Read and write**.
3. Chạy từ gốc repo với Wrangler 4.36 trở lên:

~~~sh
npx wrangler login
npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN
~~~

Nhập PAT tại lời nhắc của Wrangler. Lưu **GITHUB_TOKEN** dưới dạng secret của Worker. Cấu hình mẫu cho phép 3 yêu cầu gửi đề mỗi phút theo IP tại từng điểm Cloudflare. Worker giới hạn cả kích thước JSON và kích thước thân yêu cầu khi đọc luồng dữ liệu.

4. Trong GitHub **Settings → Secrets and variables → Actions → Variables**, tạo **SUBMIT_API_URL** bằng URL Worker cộng đường dẫn **/submit**, ví dụ **https://tn-submit-quiz.TAI-KHOAN.workers.dev/submit**. Chạy lại **Quiz library** để tạo cấu hình frontend. Bản web vẫn mở được kho chung khi chưa đặt biến này.

5. Nếu chỉ nhận đề từ một nhóm, chạy `npx wrangler secret put SUBMISSION_PIN` rồi nhập mã ngẫu nhiên dài từ 6 đến 128 ký tự, gồm chữ ASCII, số, dấu `-` hoặc `_`. Chia sẻ mã với người được phép gửi. Worker xác thực mã trước khi đọc đề và gọi GitHub.

6. Nếu dùng tên miền riêng trên Cloudflare cho Worker, đặt **Rate limiting rule** cho `/submit` và cập nhật **SUBMIT_API_URL** sang endpoint đó. Tắt hostname `workers.dev` của Worker nếu muốn mọi lượt gửi đi qua quy tắc này. Rate limit trong Worker chỉ chạy sau khi Worker đã nhận yêu cầu. [Cloudflare WAF](https://developers.cloudflare.com/waf/rate-limiting-rules/)

## Bật tự xuất bản

1. Bật **Allow squash merging**. Đặt ruleset cho `main` yêu cầu PR và check **Validate quiz files** thành công. Để đề tự xuất bản, ruleset áp dụng cho PR đó cần cho phép merge sau khi check qua mà không cần lượt duyệt thủ công. Giữ tài khoản Worker và tài khoản xuất bản ngoài danh sách bypass. [GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
2. Trong GitHub **Actions → Variables**, đặt `SUBMISSION_BOT_ID` bằng ID số của tài khoản sở hữu **GITHUB_TOKEN** của Worker. Lấy ID từ trường `id` tại `https://api.github.com/users/TEN_GITHUB`.
3. Thêm secret Actions `QUIZ_PUBLISH_TOKEN` bằng một PAT fine-grained chỉ cho repo này, có **Contents: Read and write** và **Pull requests: Read**. PAT cho phép lần merge kích hoạt workflow Pages. Workflow **Publish validated quiz submission** dùng mã kiểm định từ `main`, chỉ xuất bản PR cùng repo do tài khoản gửi đề tạo và chỉ thêm đúng một JSON.
4. Đặt biến Actions `AUTO_PUBLISH=true` cho đề góp. Đặt thêm `AUTO_PUBLISH_ADMIN=true` để thao tác của tài khoản admin trên web tự merge sau kiểm định. Dùng lại `QUIZ_PUBLISH_TOKEN` và `SUBMISSION_BOT_ID`. Đề xuất từ staff vẫn chờ merge thủ công.

GitHub Pages công khai các JSON trong `quiz-bank/` và người truy cập có thể lưu chúng. Mã nộp đề chỉ kiểm soát quyền gửi. Nếu cần hạn chế tải cả kho, cần chuyển dữ liệu khỏi Pages sang API có xác thực, trả câu hỏi theo lượt và chấm điểm ở backend.

## Bật trang quản trị

Trang quản trị chạy cùng origin với Worker, tại `/admin`. Web Pages có liên kết **Quản lý kho đề** khi đã đặt `SUBMIT_API_URL`.

1. Tạo GitHub OAuth App riêng cho kho đề. Đặt **Homepage URL** là URL Worker cộng `/admin` và **Authorization callback URL** là URL Worker cộng `/admin/callback`. [GitHub OAuth Apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
2. Thêm mục `[assets]` từ `wrangler.example.toml` vào `wrangler.toml` nếu đang dùng cấu hình cũ. Đặt `ADMIN_ORIGIN` là origin HTTPS của Worker, `GITHUB_OAUTH_CLIENT_ID` là Client ID, và `ADMIN_GITHUB_IDS` là danh sách ID số của các tài khoản quản trị, phân cách bằng dấu phẩy. Có thể lấy trường `id` tại `https://api.github.com/users/TEN_GITHUB`. Đặt `PUBLIC_SITE_URL` là URL gốc của GitHub Pages có dấu `/` cuối để bảng quản trị hiện tiêu đề đề đã xuất bản. Worker xác minh cả ID GitHub đã cấu hình và quyền ghi của tài khoản trên repo.
3. Đặt hai secret sau. Dùng Client Secret của OAuth App và một chuỗi ngẫu nhiên riêng có tối thiểu 32 ký tự cho khóa phiên.

   ~~~sh
   npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET
   npx wrangler secret put ADMIN_SESSION_SECRET
   npx wrangler deploy
   ~~~

4. Mở `/admin` và đăng nhập GitHub. Tab **Kho đề** hỗ trợ tìm, lọc, tải đề, chuyển môn, ẩn và khôi phục đề. Mục **Quản lý môn học** hỗ trợ thêm, đổi tên, sắp xếp và xóa môn. Khi chuyển môn hoặc tải đề, chọn **Thêm môn mới** ngay trong ô môn học để đưa cả hai thay đổi vào cùng một PR.
5. Trong **Chờ duyệt**, xem PR đang kiểm định và các yêu cầu gỡ. Với `AUTO_PUBLISH_ADMIN=true`, thao tác admin mới sẽ tự merge, còn các PR quản trị cũ và đề xuất từ staff cần merge thủ công. Quy tắc nhánh `main` vẫn áp dụng cho cả hai luồng.

`quiz-library.json` lưu danh mục, phân môn và trạng thái ẩn. Ẩn một đề sẽ bỏ đề khỏi bản Pages kế tiếp. Bản đã tải vào trình duyệt, bản sao và lịch sử repo công khai vẫn có thể chứa đề đó. Xóa một môn sẽ đưa đề của môn đó về **Chưa phân loại**.

### Yêu cầu gỡ và quyền staff

1. Tạo D1 database bằng `npx wrangler d1 create tn-quiz-reports`. Thêm binding `QUIZ_REPORTS` từ phần `[[d1_databases]]` trong `wrangler.example.toml` vào cấu hình Worker với `database_id` thực. Đặt cả `PUBLIC_SITE_URL` để Worker xác nhận đề đang xuất hiện trong kho công khai.
2. Chạy `npx wrangler d1 migrations apply tn-quiz-reports --remote` rồi deploy Worker. Lý do yêu cầu gỡ được lưu trong D1 và chỉ hiển thị qua API quản trị.
3. Khi cần thêm staff, đặt `STAFF_GITHUB_IDS` thành danh sách ID số GitHub được phép xem, đóng yêu cầu và đề xuất ẩn hoặc khôi phục đề. Staff có thể làm các việc đó từ trang quản trị ngay cả khi chưa có quyền ghi trong repo. Quyền merge PR quản trị vẫn theo thiết lập GitHub.

## Bật bộ đếm người đang học

Bộ đếm dùng chung D1 `QUIZ_REPORTS`. Nếu đã có database cho yêu cầu gỡ, dùng lại database đó. Nếu chưa có, tạo database và cấu hình binding theo mục trên.

1. Thêm binding `PRESENCE_RATE_LIMIT` từ `wrangler.example.toml` vào `wrangler.toml`. Dùng `namespace_id` khác nếu mã mẫu đã được dùng cho binding khác.
2. Áp dụng migration bằng `npx wrangler d1 migrations apply tn-quiz-reports --remote`. Thay `tn-quiz-reports` bằng tên database thực tế nếu khác.
3. Chạy `npx wrangler deploy` để cập nhật Worker. Push hoặc merge mã frontend vào `main` để **Quiz library** xuất bản Pages. Pages sử dụng `SUBMIT_API_URL` hiện có để tìm endpoint bộ đếm.

Chấm xanh và số đếm xuất hiện ở góc dưới bên trái. Trang làm bài đang hiển thị gửi tín hiệu mỗi 30 giây, và bộ đếm chỉ tính mã trình duyệt có tín hiệu trong 90 giây gần nhất. Nhiều tab cùng hồ sơ trình duyệt dùng chung một mã nếu trình duyệt cho phép lưu cục bộ. Worker chỉ lưu mã ngẫu nhiên và thời gian tín hiệu.

## Chạy thử trên máy

~~~sh
python -m pip install Pillow
python tools/build.py
python -m http.server 8000 --directory _site
~~~

Mở [http://localhost:8000/](http://localhost:8000/). Để thử cùng Worker local, chạy Wrangler ở cổng 8787, đặt **ALLOWED_ORIGIN=http://localhost:8000** và build với **--submit-api-url http://localhost:8787/submit**. Dùng repo thử nghiệm nếu muốn kiểm tra gửi thật. Khi build lại, chọn một thư mục mới bằng **--output**.

- [GitHub Docs về Pages và Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Cloudflare Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- [GitHub Docs về sự kiện từ PAT và GITHUB_TOKEN](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
