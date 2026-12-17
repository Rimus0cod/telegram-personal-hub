package ua.pp.telegramhub.gym;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;

public class HealthPrivacyActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        new AlertDialog.Builder(this).setTitle("Personal Hub · Health Connect")
            .setMessage("С вашего разрешения приложение читает только сумму шагов за сегодня, чтобы показать её на экране «Сегодня». Чтение происходит при открытом приложении. Шаги не сохраняются на диске, не попадают в виджеты и не отправляются на сервер или в Telegram. Остановить чтение можно в профиле. Отозвать системное разрешение можно в Health Connect.")
            .setPositiveButton(android.R.string.ok,(dialog,which)->finish())
            .setOnCancelListener(dialog->finish()).show();
    }
}
